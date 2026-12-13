package com.locallink.mobile;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.*;
import org.json.*;

/** LocalSend v2 subset. Identity is the leaf certificate digest, never the advertised alias. */
final class Transport implements Closeable {
    static final String API="/api/localsend/v2/";
    static final long TTL=86400000L;
    static final int BUFFER=128*1024;
    interface Host {
        String alias();
        boolean accept(String id,String who,String name,long size,int count) throws Exception;
        void progress(String id,String peer,String name,String state,long done,long total,boolean incoming,String text);
        void peer(JSONObject info);
        void received(String id,File local,String name) throws Exception;
        boolean stopped(String id);
    }
    final Host host;
    final File root;
    final String fingerprint;
    final SSLContext tls;
    final SSLServerSocket server;
    final ExecutorService workers=new ThreadPoolExecutor(0,8,30,TimeUnit.SECONDS,new SynchronousQueue<>());
    final ScheduledExecutorService timers=Executors.newSingleThreadScheduledExecutor();
    final Set<Socket> sockets=Collections.newSetFromMap(new ConcurrentHashMap<Socket,Boolean>());
    final Map<String,Batch> batches=new ConcurrentHashMap<>();
    final Map<String,Socket> transfers=new ConcurrentHashMap<>();
    volatile MulticastSocket udp;
    volatile boolean closed;
    static String uuid(){return UUID.randomUUID().toString();}
    static String hex(byte[] data){
        StringBuilder out=new StringBuilder();
        for(byte b:data)out.append(Integer.toHexString(256+(b&255)).substring(1));
        return out.toString();
    }
    static String digest(byte[] data)throws Exception{return hex(MessageDigest.getInstance("SHA-256").digest(data));}
    static byte[] bytes(String s){return s.getBytes(StandardCharsets.UTF_8);}
    static String utf(byte[] b){return new String(b,StandardCharsets.UTF_8);}
    static void require(boolean ok)throws IOException{if(!ok)throw new IOException("Invalid transfer");}
    static class Reject extends IOException { final int status; Reject(int n){super("HTTP "+n);status=n;} }
    // Self-issued certificates have no public CA. Match the actual TLS peer against
    // its stored fingerprint before sending any application data. Offers require consent.
    static class PeerTrust implements X509TrustManager {
        public X509Certificate[] getAcceptedIssuers(){return new X509Certificate[0];}
        public void checkClientTrusted(X509Certificate[] c,String type)throws java.security.cert.CertificateException{check(c);}
        public void checkServerTrusted(X509Certificate[] c,String type)throws java.security.cert.CertificateException{check(c);}
        void check(X509Certificate[] chain)throws java.security.cert.CertificateException{
            if(chain==null||chain.length==0)throw new java.security.cert.CertificateException();
            long now=System.currentTimeMillis();
            if(chain[0].getNotBefore().getTime()>now+120000||chain[0].getNotAfter().getTime()<now)
                throw new java.security.cert.CertificateException("Check device time");
        }
    }
    Transport(Host host,File root,KeyManager[] keys,X509Certificate cert)throws Exception{
        this.host=host;this.root=root;root.mkdirs();
        fingerprint=digest(cert.getEncoded());
        tls=SSLContext.getInstance("TLS");
        tls.init(keys,new TrustManager[]{new PeerTrust()},null);
        server=(SSLServerSocket)tls.getServerSocketFactory().createServerSocket();
        server.setReuseAddress(true);server.setNeedClientAuth(true);
        try{server.bind(new InetSocketAddress(53317));}catch(BindException used){server.bind(new InetSocketAddress(0));}
    }
    JSONObject info()throws Exception{
        return new JSONObject().put("alias",host.alias()).put("version","2.2").put("deviceType","mobile")
          .put("fingerprint",fingerprint).put("port",server.getLocalPort()).put("protocol","https")
          .put("locallink",new JSONObject().put("messages",1).put("streamDigest",1).put("resume",1));
    }
    static String peerId(SSLSocket socket)throws Exception{
        return digest(socket.getSession().getPeerCertificates()[0].getEncoded());
    }
    static boolean local(InetAddress addr){return addr instanceof Inet4Address&&(addr.isSiteLocalAddress()||addr.isLinkLocalAddress()||addr.isLoopbackAddress());}
    void observe(JSONObject obj,InetAddress ip,String verified)throws Exception{
        String id=obj.getString("fingerprint");
        if(!local(ip)||!id.matches("[a-f0-9]{64}")||id.equals(fingerprint)||!obj.optString("protocol").equals("https")||
           !obj.optString("version").startsWith("2.")||obj.optString("alias").length()>100)return;
        if(verified!=null)require(id.equals(verified));
        int port=obj.getInt("port");require(port>0&&port<65536);
        JSONObject caps=obj.optJSONObject("locallink");
        host.peer(new JSONObject().put("id",id).put("ip",ip.getHostAddress()).put("port",port)
          .put("name",obj.optString("alias",ip.getHostAddress())).put("type",obj.optString("deviceType"))
          .put("resume",caps!=null&&caps.optInt("resume")==1).put("messages",caps!=null&&caps.optInt("messages")==1)
          .put("seen",System.currentTimeMillis()));
    }
    void start(){
        new Thread(()->{
            while(!closed)try{
                SSLSocket client=(SSLSocket)server.accept();
                if(!local(client.getInetAddress())){client.close();continue;}
                sockets.add(client);
                try{workers.execute(()->serve(client));}
                catch(RejectedExecutionException busy){sockets.remove(client);client.close();}
            }catch(IOException e){if(!closed)break;}
        },"LocalLink-HTTPS").start();
        new Thread(()->{
            try(MulticastSocket socket=new MulticastSocket(null)){
                socket.setReuseAddress(true);socket.bind(new InetSocketAddress(53317));socket.setTimeToLive(1);
                socket.joinGroup(InetAddress.getByName("224.0.0.167"));udp=socket;
                announce(true);
                byte[] buf=new byte[8192];
                while(!closed){
                    DatagramPacket packet=new DatagramPacket(buf,buf.length);socket.receive(packet);
                    try{
                        JSONObject p=new JSONObject(new String(buf,0,packet.getLength(),StandardCharsets.UTF_8));
                        observe(p,packet.getAddress(),null);
                        if(p.optBoolean("announce")&&!fingerprint.equals(p.optString("fingerprint")))announce(false);
                    }catch(Exception ignored){}
                }
            }catch(IOException ignored){} // Manual pairing remains available.
        },"LocalLink-LAN").start();
        timers.scheduleWithFixedDelay(()->{
            announce(true);
            long now=System.currentTimeMillis();
            for(Batch b:batches.values())if(now>b.expires&&batches.remove(b.id,b))b.cancel();
            File[] files=root.listFiles();
            if(files!=null)for(File file:files)if(!writing.contains(file)&&file.getName().matches("[a-f0-9]{64}\\.part")&&now-file.lastModified()>TTL)file.delete();
        },10,15,TimeUnit.SECONDS);
    }
    long lastAnnouncement;
    synchronized void announce(boolean request){
        if(udp==null||closed||System.currentTimeMillis()-lastAnnouncement<1000)return;
        try{
            lastAnnouncement=System.currentTimeMillis();
            byte[] payload=bytes(info().put("announce",request).toString());
            udp.send(new DatagramPacket(payload,payload.length,InetAddress.getByName("224.0.0.167"),53317));
        }catch(Exception ignored){}
    }
    void discover(String address)throws Exception{
        String[] parts=address.trim().split(":");
        require(parts.length<=2&&parts[0].matches("[0-9.]+"));
        InetAddress ip=InetAddress.getByName(parts[0]);require(local(ip));
        JSONObject endpoint=new JSONObject().put("ip",parts[0]).put("port",parts.length==1?53317:Integer.parseInt(parts[1]));
        JSONObject remote=request(endpoint,"register",info(),null,0,"");
        observe(remote,ip,endpoint.getString("id"));
    }
    static String line(InputStream in)throws IOException{
        ByteArrayOutputStream b=new ByteArrayOutputStream();
        while(b.size()<8192){
            int c=in.read();if(c<0)throw new EOFException();
            if(c==10)return utf(b.toByteArray()).trim();
            b.write(c);
        }
        throw new IOException("Header too large");
    }
    static Map<String,String> headers(InputStream in)throws IOException{
        Map<String,String> data=new HashMap<>();
        for(int i=0;i<64;i++){
            String row=line(in);if(row.isEmpty())return data;
            int k=row.indexOf(':');require(k>0);
            data.put(row.substring(0,k).trim().toLowerCase(Locale.ROOT),row.substring(k+1).trim());
        }
        throw new IOException("Too many headers");
    }
    static long length(Map<String,String> h){return Long.parseLong(h.containsKey("content-length")?h.get("content-length"):"0");}
    static byte[] read(InputStream in,long length)throws IOException{
        require(length>=0&&length<=4194304);
        byte[] data=new byte[(int)length];new DataInputStream(in).readFully(data);return data;
    }
    static JSONObject reply(InputStream in)throws Exception{
        String[] status=line(in).split(" ");int code=Integer.parseInt(status[1]);
        if(code<200||code>=300)throw new Reject(code);
        Map<String,String> h=headers(in);
        if(code==204)return new JSONObject().put("finished",true);
        byte[] data;
        if("chunked".equalsIgnoreCase(h.get("transfer-encoding"))){
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            while(true){
                long n=Long.parseLong(line(in),16);if(n==0)break;
                require(n<=4194304-out.size());out.write(read(in,n));require(line(in).isEmpty());
            }
            data=out.toByteArray();
        }else data=read(in,length(h));
        return data.length==0?new JSONObject():new JSONObject(utf(data));
    }
    void progress(String id,JSONObject p,String name,String state,long done,long total,boolean incoming,String text){
        host.progress(id,p.optString("id",p.optString("fingerprint")),name,state,done,total,incoming,text);
    }
    JSONObject request(JSONObject peer,String action,JSONObject json,File source,long offset,String id)throws Exception{
        InetAddress addr=InetAddress.getByName(peer.getString("ip"));require(local(addr));
        try(SSLSocket socket=(SSLSocket)tls.getSocketFactory().createSocket()){
            sockets.add(socket);if(!id.isEmpty())transfers.put(id,socket);
            try{
                socket.connect(new InetSocketAddress(addr,peer.getInt("port")),7000);
                socket.setSoTimeout(180000);socket.startHandshake();
                String cert=peerId(socket);
                if(peer.has("id"))require(cert.equals(peer.getString("id")));
                else{require(action.equals("register"));peer.put("id",cert);}
                OutputStream out=new BufferedOutputStream(socket.getOutputStream(),BUFFER);
                byte[] body=json==null?null:bytes(json.toString());
                boolean stream=source!=null&&peer.optBoolean("resume");
                String size=stream?"Transfer-Encoding: chunked\r\nTrailer: X-LocalLink-SHA256":"Content-Length: "+(source==null?body.length:source.length());
                out.write(bytes("POST "+API+action+" HTTP/1.1\r\nHost: "+addr.getHostAddress()+"\r\nConnection: close\r\nContent-Type: "+(source==null?"application/json":"application/octet-stream")+"\r\n"+size+"\r\n\r\n"));
                if(source==null)out.write(body);
                else try(InputStream input=new FileInputStream(source)){
                    MessageDigest sha=MessageDigest.getInstance("SHA-256");
                    byte[] buffer=new byte[BUFFER];long done=0,last=0;
                    for(int n;(n=input.read(buffer))!=-1;){
                        if(host.stopped(id))throw new InterruptedIOException();
                        sha.update(buffer,0,n);
                        int skip=(int)Math.min(n,Math.max(0,offset-done));done+=n;
                        if(n==skip)continue;
                        if(stream)out.write(bytes(Integer.toHexString(n-skip)+"\r\n"));
                        out.write(buffer,skip,n-skip);
                        if(stream)out.write(bytes("\r\n"));
                        if(System.currentTimeMillis()-last>=200){
                            last=System.currentTimeMillis();
                            progress(id,peer,"","sending",done,source.length(),false,null);
                        }
                    }
                    require(done==source.length());
                    if(stream)out.write(bytes("0\r\nX-LocalLink-SHA256: "+hex(sha.digest())+"\r\n\r\n"));
                }
                out.flush();return reply(new BufferedInputStream(socket.getInputStream()));
            }finally{sockets.remove(socket);if(!id.isEmpty())transfers.remove(id,socket);}
        }
    }
    static String checksum(File file)throws Exception{
        MessageDigest sha=MessageDigest.getInstance("SHA-256");byte[] buf=new byte[BUFFER];
        try(InputStream in=new FileInputStream(file)){for(int n;(n=in.read(buf))!=-1;)sha.update(buf,0,n);}
        return hex(sha.digest());
    }
    void send(JSONObject peer,String id,String name,File source,String text)throws Exception{
        progress(id,peer,name,"waiting",0,source==null?0:source.length(),false,text);
        if(text!=null){
            require(peer.optBoolean("messages")&&bytes(text).length<=65536);
            require(request(peer,"locallink-message",new JSONObject().put("info",info()).put("text",text),null,0,id).optBoolean("received"));
        }else{
            sendFiles(peer,Collections.singletonMap(id,source),Collections.singletonMap(id,name));
            return;
        }
        progress(id,peer,name,"sent",0,0,false,text);
    }
    void sendFiles(JSONObject peer,Map<String,File> sources,Map<String,String> names)throws Exception{
        JSONObject manifest=new JSONObject();
        String first=sources.keySet().iterator().next();
        for(String id:sources.keySet()){
            File file=sources.get(id);require(file.isFile());
            if(host.stopped(id))throw new InterruptedIOException();
            JSONObject meta=new JSONObject().put("id",id).put("fileName",safePath(names.get(id)))
                .put("fileType","application/octet-stream").put("size",file.length());
            if(peer.optBoolean("resume"))meta.put("streamDigest",true).put("resumeId",id);
            else meta.put("sha256",checksum(file));
            manifest.put(id,meta);
        }
        JSONObject prepared=request(peer,"prepare-upload",new JSONObject().put("info",info()).put("files",manifest),null,0,first);
        String sid=prepared.getString("sessionId");
        require(sid.matches("[a-zA-Z0-9_-]{1,128}"));
        try{
            for(String id:sources.keySet()){
                if(host.stopped(id))throw new InterruptedIOException();
                File source=sources.get(id);
                String token=prepared.getJSONObject("files").getString(id);
                require(token.matches("[a-zA-Z0-9_-]{1,128}"));
                long offset=prepared.has("offsets")?prepared.getJSONObject("offsets").optLong(id,0):0;
                require(offset>=0&&(offset==0||offset<source.length())&&(offset==0||peer.optBoolean("resume")));
                request(peer,"upload?sessionId="+sid+"&fileId="+id+"&token="+token,null,source,offset,id);
                progress(id,peer,names.get(id),"sent",source.length(),source.length(),false,null);
            }
        }catch(Exception e){
            try{request(peer,"cancel?sessionId="+sid,new JSONObject(),null,0,"");}catch(Exception ignored){}
            throw e;
        }
    }
    static void answer(OutputStream out,int code,JSONObject data)throws IOException{
        byte[] body=bytes(data==null?"{}":data.toString());
        out.write(bytes("HTTP/1.1 "+code+" Result\r\nContent-Type: application/json\r\nContent-Length: "+body.length+"\r\nConnection: close\r\n\r\n"));
        out.write(body);out.flush();
    }
    static class Part {
        String id=uuid(),token=uuid(),name,expected;
        File partial;
        boolean streaming;
        long size,offset;
    }
    final class Batch {
        String id=uuid(),peer;
        Map<String,Part> files=new ConcurrentHashMap<>();
        volatile long expires=System.currentTimeMillis()+600000;
        void cancel(){for(Part f:files.values())stop(f.id);}
    }
    static String safePath(String name)throws IOException{
        require(name.length()>0&&name.length()<2048);
        for(String part:name.split("/",-1))require(!part.isEmpty()&&!part.equals("..")&&!part.equals(".")&&
          !part.matches(".*[\\\\:\\x00-\\x1f].*")&&part.length()<=180);
        return name;
    }
    JSONObject prepare(JSONObject obj,String peer)throws Exception{
        if(batches.size()>=8)throw new Reject(429);
        JSONObject list=obj.getJSONObject("files"),tokens=new JSONObject(),offsets=new JSONObject();
        require(list.length()>0&&list.length()<=10000);
        Batch batch=new Batch();batch.peer=peer;
        long total=0,needed=0;
        String first="";
        for(Iterator<String> it=list.keys();it.hasNext();){
            String key=it.next();JSONObject f=list.getJSONObject(key);
            Part part=new Part();
            part.name=safePath(f.getString("fileName"));
            if(first.isEmpty())first=part.name;
            part.size=f.getLong("size");require(part.size>=0&&part.size<=Long.MAX_VALUE-total);
            part.streaming=f.optBoolean("streamDigest");
            part.expected=f.optString("sha256","");
            require(part.streaming||part.expected.matches("[0-9A-Fa-f]{64}"));
            String retry=f.optString("resumeId","");
            boolean canResume=part.streaming&&retry.matches("[a-f0-9-]{36}");
            part.partial=new File(root,digest(bytes(peer+":"+(canResume?retry:part.id)+":"+part.size+":"+part.name))+".part");
            if(canResume&&part.partial.length()<part.size&&System.currentTimeMillis()-part.partial.lastModified()<TTL)
                part.offset=part.partial.length();
            total+=part.size;needed+=part.size-part.offset;
            batch.files.put(key,part);tokens.put(key,part.token);
            if(canResume)offsets.put(key,part.offset);
        }
        if(needed>root.getUsableSpace())throw new Reject(507);
        if(!host.accept(batch.id,obj.getJSONObject("info").getString("alias"),first,total,list.length()))throw new Reject(403);
        batches.put(batch.id,batch);
        return new JSONObject().put("sessionId",batch.id).put("files",tokens).put("offsets",offsets);
    }
    final Set<File> writing=Collections.newSetFromMap(new ConcurrentHashMap<File,Boolean>());
    void receive(SSLSocket socket,InputStream in,Map<String,String> h,Batch batch,String key,String token)throws Exception{
        Part part=batch.files.get(key);
        if(part==null||!part.token.equals(token)||!writing.add(part.partial))throw new Reject(403);
        transfers.put(part.id,socket);
        long count=part.offset,last=0;
        try{
            if(part.offset>0)require(part.partial.length()==part.offset);
            if(part.size-count>root.getUsableSpace())throw new Reject(507);
            boolean chunked="chunked".equalsIgnoreCase(h.get("transfer-encoding"));
            if(!chunked)require(length(h)==part.size-count);
            String expected=part.expected;
            MessageDigest sha=MessageDigest.getInstance("SHA-256");
            byte[] buf=new byte[BUFFER];
            if(count>0)try(InputStream prefix=new FileInputStream(part.partial)){
                for(int n;(n=prefix.read(buf))!=-1;)sha.update(buf,0,n);
            }
            try(OutputStream output=new FileOutputStream(part.partial,count>0)){
                do{
                    long left=chunked?Long.parseLong(line(in),16):length(h);
                    require(left>=0&&left<=part.size-count);
                    if(chunked&&left==0){
                        if(part.streaming)expected=headers(in).get("x-locallink-sha256");
                        break;
                    }
                    while(left>0){
                        if(host.stopped(part.id))throw new InterruptedIOException();
                        int n=in.read(buf,0,(int)Math.min(left,buf.length));if(n<0)throw new EOFException();
                        output.write(buf,0,n);sha.update(buf,0,n);count+=n;left-=n;
                        if(System.currentTimeMillis()-last>200){
                            last=System.currentTimeMillis();batch.expires=last+600000;
                            host.progress(part.id,batch.peer,part.name,"receiving",count,part.size,true,null);
                        }
                    }
                    if(chunked)require(line(in).isEmpty());
                }while(chunked);
            }
            if(count!=part.size||!hex(sha.digest()).equalsIgnoreCase(expected)){
                part.partial.delete();throw new Reject(422);
            }
            File complete=new File(root,part.id);
            require(part.partial.renameTo(complete));
            host.received(part.id,complete,part.name);
            host.progress(part.id,batch.peer,part.name,"received",count,part.size,true,null);
        }catch(Exception failure){
            host.progress(part.id,batch.peer,part.name,"failed",count,part.size,true,null);
            throw failure;
        }finally{
            transfers.remove(part.id);writing.remove(part.partial);
            batch.files.remove(key);
            if(batch.files.isEmpty())batches.remove(batch.id);
        }
    }
    void serve(SSLSocket socket){
        try(SSLSocket s=socket){
            s.setSoTimeout(120000);s.startHandshake();
            String peer=peerId(s);
            InputStream in=new BufferedInputStream(s.getInputStream(),BUFFER);
            OutputStream out=s.getOutputStream();
            try{
                String[] start=line(in).split(" ");
                require(start.length==3&&start[1].startsWith(API));
                String[] url=start[1].substring(API.length()).split("\\?",2);
                Map<String,String> h=headers(in);
                if(start[0].equals("GET")&&url[0].equals("info")){answer(out,200,info());return;}
                require(start[0].equals("POST"));
                if(url[0].equals("upload")||url[0].equals("cancel")){
                    Map<String,String> params=new HashMap<>();
                    for(String param:url[1].split("&")){
                        String[] pair=param.split("=",2);params.put(pair[0],URLDecoder.decode(pair[1],"UTF-8"));
                    }
                    Batch b=batches.get(params.get("sessionId"));
                    if(b==null||!peer.equals(b.peer))throw new Reject(403);
                    if(url[0].equals("cancel")){batches.remove(b.id);b.cancel();}
                    else receive(s,in,h,b,params.get("fileId"),params.get("token"));
                    answer(out,200,null);return;
                }
                JSONObject obj=new JSONObject(utf(read(in,length(h))));
                boolean register=url[0].equals("register");
                JSONObject remote=register?obj:obj.getJSONObject("info");
                require(peer.equals(remote.getString("fingerprint")));
                observe(remote,s.getInetAddress(),peer);
                if(register)answer(out,200,info());
                else if(url[0].equals("prepare-upload"))answer(out,200,prepare(obj,peer));
                else if(url[0].equals("locallink-message")){
                    String text=obj.getString("text"),id=uuid();require(bytes(text).length<=65536);
                    if(!host.accept(id,remote.getString("alias"),text,bytes(text).length,1))throw new Reject(403);
                    host.progress(id,peer,"","received",0,0,true,text);
                    answer(out,200,new JSONObject().put("received",true));
                }else answer(out,404,null);
            }catch(Exception e){answer(out,e instanceof Reject?((Reject)e).status:400,null);}
        }catch(Exception ignored){}finally{sockets.remove(socket);}
    }
    void stop(String id){
        Socket socket=transfers.get(id);if(socket!=null)try{socket.close();}catch(IOException ignored){}
    }
    public void close(){
        closed=true;
        if(udp!=null)udp.close();
        try{server.close();}catch(IOException ignored){}
        for(Socket socket:sockets)try{socket.close();}catch(IOException ignored){}
        timers.shutdownNow();workers.shutdownNow();
    }
}
