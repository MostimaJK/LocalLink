package com.locallink.mobile;

import android.app.*;
import android.content.*;
import android.net.wifi.WifiManager;
import android.os.*;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.security.keystore.*;
import java.io.*;
import java.net.Socket;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.*;
import org.json.*;

public final class LinkService extends Service implements Transport.Host {
    final class Local extends Binder { LinkService instance(){return LinkService.this;} }
    public IBinder onBind(Intent i){return new Local();}
    volatile Runnable listener;
    volatile Transport transport;
    volatile String error="";
    SharedPreferences prefs;
    final Map<String,JSONObject> devices=new ConcurrentHashMap<>();
    final Map<String,JSONObject> offers=new ConcurrentHashMap<>();
    final Map<String,ArrayBlockingQueue<Boolean>> pending=new ConcurrentHashMap<>();
    final Set<String> paused=Collections.newSetFromMap(new ConcurrentHashMap<String,Boolean>());
    final LinkedHashMap<String,JSONObject> history=new LinkedHashMap<>();
    final ExecutorService io=Executors.newFixedThreadPool(2);
    final Handler handler=new Handler(Looper.getMainLooper());
    WifiManager.MulticastLock multicast;
    PowerManager.WakeLock wake;
    boolean active;
    File root;
    public String alias(){return prefs.getString("name",Build.MODEL);}
    boolean chinese(){return Locale.getDefault().getLanguage().equals("zh");}
    void update(){Runnable l=listener;if(l!=null)l.run();}
    void failure(Exception e){error=e.getMessage()==null?e.getClass().getSimpleName():e.getMessage();update();}
    public void onCreate(){
        super.onCreate();
        root=new File(getFilesDir(),"received");root.mkdirs();
        prefs=getSharedPreferences("ll",MODE_PRIVATE);
        try{
            JSONArray rows=new JSONArray(prefs.getString("history","[]"));
            for(int i=0;i<rows.length();i++){
                JSONObject row=rows.getJSONObject(i);
                if(inFlight(row))row.put("state","failed");
                history.put(row.getString("id"),row);
            }
        }catch(Exception e){failure(e);}
        NotificationManager nm=getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("transfer","LocalLink",NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel("offers","LocalLink · Receive",NotificationManager.IMPORTANCE_DEFAULT));
        wake=getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"LocalLink:Transfer");
        try{
            multicast=getApplicationContext().getSystemService(WifiManager.class).createMulticastLock("LocalLink");
            multicast.acquire();
        }catch(Exception ignored){}
        handler.postDelayed(new Runnable(){
            public void run(){
                if(io.isShutdown())return;
                if(devices.entrySet().removeIf(e->System.currentTimeMillis()-e.getValue().optLong("seen")>=45000))update();
                handler.postDelayed(this,10000);
            }
        },10000);
        io.execute(()->{
            try{
                KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
                String alias="ll-tls-ec";
                if(!store.containsAlias(alias)){
                    KeyPairGenerator generator=KeyPairGenerator.getInstance("EC","AndroidKeyStore");
                    generator.initialize(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN|KeyProperties.PURPOSE_VERIFY)
                      .setAlgorithmParameterSpec(new java.security.spec.ECGenParameterSpec("secp256r1"))
                      .setDigests(KeyProperties.DIGEST_NONE,KeyProperties.DIGEST_SHA256,KeyProperties.DIGEST_SHA384,KeyProperties.DIGEST_SHA512)
                      .setCertificateNotAfter(new Date(System.currentTimeMillis()+3650L*86400000)).build());
                    generator.generateKeyPair();
                }
                PrivateKey key=(PrivateKey)store.getKey(alias,null);
                X509Certificate cert=(X509Certificate)store.getCertificate(alias);
                X509KeyManager km=new X509KeyManager(){
                    public String[] getClientAliases(String t,Principal[] p){return new String[]{alias};}
                    public String[] getServerAliases(String t,Principal[] p){return new String[]{alias};}
                    public String chooseClientAlias(String[] t,Principal[] p,Socket s){return alias;}
                    public String chooseServerAlias(String t,Principal[] p,Socket s){return t.equals("EC")?alias:null;}
                    public PrivateKey getPrivateKey(String a){return key;}
                    public X509Certificate[] getCertificateChain(String a){return new X509Certificate[]{cert};}
                };
                Transport next=new Transport(this,root,new KeyManager[]{km},cert);
                if(io.isShutdown()){next.close();return;}
                transport=next;next.start();update();
            }catch(Exception e){failure(e);}
        });
    }
    Notification notification(String channel,String title,String body){
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,Main.class),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this,channel).setSmallIcon(R.drawable.notification).setContentTitle(title)
            .setContentText(body).setContentIntent(open).setOnlyAlertOnce(true).build();
    }
    boolean inFlight(JSONObject row){String s=row.optString("state");return s.equals("sending")||s.equals("receiving")||s.equals("waiting");}
    synchronized void foreground(){
        boolean wanted=!offers.isEmpty()||preparing>0;
        for(JSONObject r:history.values())if(inFlight(r)){wanted=true;break;}
        if(wanted==active)return;
        if(wanted){
            try{
                startService(new Intent(this,LinkService.class));
                startForeground(9,notification("transfer","LocalLink",chinese()?"正在传输文件":"Transferring files"));
                wake.acquire(3600000);active=true;
            }catch(Exception e){failure(e);}
        }else{
            active=false;if(wake.isHeld())wake.release();
            stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
        }
    }
    int preparing;
    volatile int preparingFiles;
    synchronized void staging(int delta){preparingFiles+=delta;preparing(delta);update();}
    synchronized void preparing(int delta){preparing+=delta;foreground();}
    public void peer(JSONObject device){
        String id=device.optString("id");
        if(devices.size()>=256&&!devices.containsKey(id))devices.entrySet().removeIf(e->System.currentTimeMillis()-e.getValue().optLong("seen")>45000);
        if(devices.size()<256||devices.containsKey(id)){devices.put(id,device);update();}
    }
    public boolean accept(String id,String who,String name,long size,int count)throws Exception{
        if(!prefs.getBoolean("receive",true)||pending.size()>=4)return false;
        ArrayBlockingQueue<Boolean> answer=new ArrayBlockingQueue<>(1);
        pending.put(id,answer);offers.put(id,new JSONObject().put("id",id).put("name",name).put("peer",who).put("size",size).put("count",count));
        update();NotificationManager nm=getSystemService(NotificationManager.class);
        try{
            nm.notify(id,10,notification("offers","LocalLink · "+who,chinese()?"点击确认接收":"Tap to review transfer"));
            boolean ok=Boolean.TRUE.equals(answer.poll(120,TimeUnit.SECONDS));
            if(ok){preparing(1);handler.postDelayed(()->preparing(-1),15000);}
            return ok;
        }finally{nm.cancel(id,10);pending.remove(id);offers.remove(id);update();}
    }
    public boolean stopped(String id){return paused.contains(id);}
    void stopJob(String id){paused.add(id);if(transport!=null)transport.stop(id);}
    synchronized JSONObject record(String id){return history.get(id);}
    public synchronized void progress(String id,String peer,String name,String state,long done,long total,boolean incoming,String text){
        try{
            JSONObject r=history.get(id);
            boolean fresh=r==null;
            if(fresh){
                r=new JSONObject().put("id",id).put("peer",peer).put("time",System.currentTimeMillis()).put("incoming",incoming);
                history.put(id,r);
            }
            if(!name.isEmpty())r.put("name",name);
            if(text!=null)r.put("text",text);
            if(state.equals("failed")&&paused.contains(id))state="paused";
            if(state.equals("waiting")){r.remove("rate");r.remove("error");}
            long now=System.currentTimeMillis(),dt=now-r.optLong("sample",now);
            long diff=done-r.optLong("done");
            if(dt>0&&diff>0&&state.equals(r.optString("state")))r.put("rate",diff*1000.0/dt);
            r.put("state",state).put("done",done).put("size",total).put("sample",now);
            if(fresh||!inFlight(r))save();
            foreground();update();
        }catch(Exception e){failure(e);}
    }
    synchronized void save(){
        prefs.edit().putString("history",new JSONArray(history.values()).toString()).apply();
    }
    public void received(String id,File file,String name){
        String tree=prefs.getString("tree","");
        if(tree.isEmpty())return;
        io.execute(()->{
            preparing(1);
            Uri doc=null;
            try{
                Uri rootUri=Uri.parse(tree);
                Uri parent=DocumentsContract.buildDocumentUriUsingTree(rootUri,DocumentsContract.getTreeDocumentId(rootUri));
                doc=DocumentsContract.createDocument(getContentResolver(),parent,"application/octet-stream",new File(name).getName());
                if(doc==null)throw new IOException("Cannot export file");
                try(InputStream in=new FileInputStream(file);OutputStream out=getContentResolver().openOutputStream(doc)){
                    byte[] b=new byte[Transport.BUFFER];for(int n;(n=in.read(b))!=-1;)out.write(b,0,n);
                }
            }catch(Exception e){
                if(doc!=null)try{DocumentsContract.deleteDocument(getContentResolver(),doc);}catch(Exception ignored){}
                failure(e);
            }finally{preparing(-1);}
        });
    }
    synchronized String snapshot(){
        try{
            JSONArray peers=new JSONArray();
            for(JSONObject device:devices.values())if(System.currentTimeMillis()-device.optLong("seen")<45000)peers.put(device);
            JSONObject s=new JSONObject().put("devices",peers).put("preparing",preparingFiles)
              .put("tree",prefs.getString("tree","")).put("history",new JSONArray(history.values()))
              .put("offers",new JSONArray(offers.values())).put("name",alias()).put("receive",prefs.getBoolean("receive",true))
              .put("online",transport!=null).put("error",error);
            error="";return s.toString();
        }catch(Exception e){return "{}";}
    }
    File source(String id){return new File(getFilesDir(),"upload-"+id);}
    void batch(String peer,Collection<JSONObject> files)throws Exception{
        JSONObject target=devices.get(peer);
        Map<String,File> sources=new LinkedHashMap<>();
        Map<String,String> names=new HashMap<>();
        for(JSONObject item:files){
            String id=item.getString("id"),name=item.getString("name");
            paused.remove(id);sources.put(id,source(id));names.put(id,name);
            progress(id,peer,name,"waiting",0,source(id).length(),false,null);
        }
        io.execute(()->{
            try{transport.sendFiles(target,sources,names);}
            catch(Exception e){if(!(e instanceof InterruptedIOException))failure(e);}
            finally{
                for(String id:sources.keySet()){
                    JSONObject row=record(id);
                    if(row!=null&&"sent".equals(row.optString("state")))source(id).delete();
                    else progress(id,peer,names.get(id),"failed",row==null?0:row.optLong("done"),source(id).length(),false,null);
                }
            }
        });
    }
    void send(String peer,String id,String name,String text){
        JSONObject target=devices.get(peer);
        if(target==null||transport==null){error="Device offline";update();return;}
        paused.remove(id);
        File file=source(id);
        progress(id,peer,name,"waiting",0,file.length(),false,text);
        io.execute(()->{
            try{
                if(stopped(id))throw new InterruptedIOException();
                if(text==null&&!file.isFile())throw new FileNotFoundException();
                transport.send(target,id,name,file,text);
                file.delete();
            }catch(Exception e){
                if(!stopped(id))failure(e);
                progress(id,peer,name,"failed",0,file.length(),false,text);
            }
        });
    }
    public void onTimeout(int startId,int type){stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();if(transport!=null)transport.close();}
    public void onDestroy(){
        if(transport!=null)transport.close();io.shutdownNow();
        handler.removeCallbacksAndMessages(null);
        if(multicast!=null&&multicast.isHeld())multicast.release();
        if(wake!=null&&wake.isHeld())wake.release();
        super.onDestroy();
    }
}
