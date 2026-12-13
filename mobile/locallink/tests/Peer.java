package com.locallink.mobile;
import java.io.*;
import java.security.*;
import java.security.cert.X509Certificate;
import javax.net.ssl.*;
import org.json.JSONObject;

public class Peer implements Transport.Host {
 JSONObject target;
 Transport link;boolean cut=true;
 public String alias(){return "Android test";}
 public void peer(JSONObject peer){target=peer;}
 public boolean stopped(String id){return false;}
 public boolean accept(String id,String peer,String name,long size,int count){return true;}
 public void received(String id,File file,String name)throws Exception{System.out.println("RECEIVED "+Transport.checksum(file));}
 public void progress(String id,String peer,String name,String state,long done,long total,boolean incoming,String text){
  if(incoming&&done>0&&state.equals("receiving")&&cut){cut=false;link.stop(id);System.out.println("CUT");}
  if(text!=null&&incoming)System.out.println("TEXT "+text);
 }
 public static void main(String[] args)throws Exception{
  KeyStore key=KeyStore.getInstance("PKCS12");char[] password="test-store".toCharArray();
  try(InputStream in=new FileInputStream(args[0])){key.load(in,password);}
  KeyManagerFactory km=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
  km.init(key,password);Peer host=new Peer();
  try(Transport t=new Transport(host,new File(args[1]),km.getKeyManagers(),(X509Certificate)key.getCertificate("test"))){
   host.link=t;t.start();t.discover(args[2]);System.out.println("READY "+t.server.getLocalPort());
   String id=Transport.uuid();
   try{t.send(host.target,id,"sample.bin",new File(args[3]),null);throw new AssertionError("Expected disconnect");}
   catch(IOException expected){Thread.sleep(400);}
   t.send(host.target,id,"sample.bin",new File(args[3]),null);
   String one=Transport.uuid(),two=Transport.uuid();
   t.sendFiles(host.target,java.util.Map.of(one,new File(args[3]),two,new File(args[3])),
      java.util.Map.of(one,"folder/a.bin",two,"folder/b.bin"));
   t.send(host.target,Transport.uuid(),"",null,"from Android");
   System.out.println("SENT");
   System.in.read();
  }
 }
}
