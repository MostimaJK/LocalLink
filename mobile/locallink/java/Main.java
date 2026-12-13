package com.locallink.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.*;
import android.provider.OpenableColumns;
import android.provider.DocumentsContract;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.view.*;
import android.webkit.*;
import android.widget.Toast;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

public final class Main extends Activity {
    static final String ORIGIN="https://app.locallink.invalid/";
    WebView web;
    LinkService service;
    PermissionRequest camera;
    final Map<String,JSONObject> drafts=new LinkedHashMap<>();
    String sharedText="";
    boolean queued;
    final Handler handler=new Handler(Looper.getMainLooper());
    final ServiceConnection binding=new ServiceConnection(){
        public void onServiceConnected(ComponentName name,IBinder binder){
            service=((LinkService.Local)binder).instance();service.listener=()->handler.post(Main.this::refresh);
            collect(getIntent());refresh();
        }
        public void onServiceDisconnected(ComponentName name){service=null;}
    };
    protected void onCreate(Bundle state){
        super.onCreate(state);
        web=new WebView(this);setContentView(web);
        web.setBackgroundColor(0xff0c0c0e);
        web.setOnApplyWindowInsetsListener((v,insets)->{
            if(Build.VERSION.SDK_INT>=30){
                android.graphics.Insets i=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.ime()|WindowInsets.Type.displayCutout());
                v.setPadding(i.left,i.top,i.right,i.bottom);
                return WindowInsets.CONSUMED;
            }
            return v.onApplyWindowInsets(insets);
        });
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient(){
            public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return true;}
            public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest request){
                String url=request.getUrl().toString();
                if(url.startsWith(ORIGIN)){
                    String file=request.getUrl().getPath().substring(1);
                    if(file.matches("image/[a-f0-9-]{36}")){
                        File photo=new File(new File(getFilesDir(),"received"),file.substring(6));
                        try{
                            BitmapFactory.Options o=new BitmapFactory.Options();o.inSampleSize=1;o.inJustDecodeBounds=true;
                            BitmapFactory.decodeFile(photo.getPath(),o);
                            if(o.outWidth>0&&o.outHeight>0){
                                int limit="full".equals(request.getUrl().getQuery())?1600:320;
                                while(Math.max(o.outWidth,o.outHeight)/o.inSampleSize>limit)o.inSampleSize*=2;
                                o.inJustDecodeBounds=false;
                                Bitmap img=BitmapFactory.decodeFile(photo.getPath(),o);
                                if(img!=null){
                                    ByteArrayOutputStream buf=new ByteArrayOutputStream();
                                    img.compress(Bitmap.CompressFormat.JPEG,86,buf);img.recycle();
                                    return new WebResourceResponse("image/jpeg",null,new ByteArrayInputStream(buf.toByteArray()));
                                }
                            }
                        }catch(Exception ignored){}
                    }
                    if(file.matches("(index\\.html|phone\\.css|app\\.css|app\\.js|lucide\\.min\\.js|jsqr\\.min\\.js)"))try{
                        return new WebResourceResponse(file.endsWith(".css")?"text/css":file.endsWith(".js")?"text/javascript":"text/html","utf-8",getAssets().open(file));
                    }catch(Exception ignored){}
                }
                return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
            }
            public void onPageFinished(WebView v,String url){refresh();}
        });
        web.setWebChromeClient(new WebChromeClient(){
            public void onPermissionRequest(PermissionRequest req){
                if(!"app.locallink.invalid".equals(req.getOrigin().getHost())||
                   !Arrays.asList(req.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)){req.deny();return;}
                if(checkSelfPermission("android.permission.CAMERA")==PackageManager.PERMISSION_GRANTED)
                    req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                else{camera=req;requestPermissions(new String[]{"android.permission.CAMERA"},5);}
            }
            public void onPermissionRequestCanceled(PermissionRequest req){if(camera==req)camera=null;}
        });
        web.addJavascriptInterface(new Actions(),"LocalLink");
        web.loadUrl(ORIGIN+"index.html");
        bindService(new Intent(this,LinkService.class),binding,BIND_AUTO_CREATE);
        if(Build.VERSION.SDK_INT>=33)getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0,this::back);
    }
    public void onRequestPermissionsResult(int code,String[] p,int[] r){
        super.onRequestPermissionsResult(code,p,r);
        if(code==5&&camera!=null){
            if(r.length>0&&r[0]==0)camera.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});else camera.deny();
            camera=null;
        }
    }
    void back(){web.evaluateJavascript("window.goBack && goBack()",result->{if(!"true".equals(result))moveTaskToBack(true);});}
    public void onBackPressed(){back();}
    protected void onNewIntent(Intent i){super.onNewIntent(i);setIntent(i);if(service!=null)collect(i);}
    protected void onResume(){super.onResume();refresh();}
    protected void onDestroy(){
        if(service!=null)service.listener=null;
        unbindService(binding);handler.removeCallbacksAndMessages(null);web.destroy();super.onDestroy();
    }
    void refresh(){
        if(queued||isDestroyed())return;
        queued=true;
        handler.postDelayed(()->{
            queued=false;if(service==null||isDestroyed())return;
            try{
                JSONObject state=new JSONObject(service.snapshot()).put("drafts",new JSONArray(drafts.values())).put("shared",sharedText);
                web.evaluateJavascript("window.update && update("+JSONObject.quote(state.toString())+")",null);
            }catch(Exception e){toast(e);}
        },80);
    }
    void toast(Exception e){Toast.makeText(this,e.getMessage()==null?"LocalLink":e.getMessage(),Toast.LENGTH_LONG).show();}
    void collect(Intent intent){
        if(intent==null)return;
        if(Intent.ACTION_SEND.equals(intent.getAction())){
            Uri file=intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if(file!=null)stage(file);
            else{CharSequence text=intent.getCharSequenceExtra(Intent.EXTRA_TEXT);if(text!=null)sharedText=text.toString();}
        }else if(Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())){
            ArrayList<Uri> uris=intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if(uris!=null)for(Uri uri:uris)stage(uri);
        }
        setIntent(new Intent());refresh();
    }
    void stage(Uri uri){stage(uri,"");}
    void stage(Uri uri,String prefix){
        if(uri==null||!"content".equals(uri.getScheme())||service==null||Received.AUTH.equals(uri.getAuthority()))return;
        LinkService s=service;String id=Transport.uuid();File file=s.source(id);
        s.staging(1);
        s.io.execute(()->{
            try{
                String title="File";
                try(android.database.Cursor cursor=getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
                    if(cursor!=null&&cursor.moveToFirst()&&!cursor.isNull(0))title=cursor.getString(0);
                }
                title=title.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]","_");
                if(title.length()>180)title=title.substring(0,180);
                try(InputStream in=getContentResolver().openInputStream(uri);OutputStream out=new FileOutputStream(file)){
                    if(in==null)throw new IOException("Cannot read file");
                    byte[] buf=new byte[Transport.BUFFER];
                    for(int n;(n=in.read(buf))!=-1;)out.write(buf,0,n);
                }
                JSONObject row=new JSONObject().put("id",id).put("name",prefix+title).put("size",file.length());
                handler.post(()->{drafts.put(id,row);refresh();});
            }catch(Exception e){file.delete();s.failure(e);}finally{s.staging(-1);}
        });
    }
    void folder(Uri tree,String doc,String prefix,Set<String> seen,int depth)throws Exception{
        if(depth>32||seen.size()>1000)throw new IOException("Folder limit reached");
        if(!seen.add(doc))return;
        Uri children=DocumentsContract.buildChildDocumentsUriUsingTree(tree,doc);
        String[] columns={DocumentsContract.Document.COLUMN_DOCUMENT_ID,DocumentsContract.Document.COLUMN_DISPLAY_NAME,DocumentsContract.Document.COLUMN_MIME_TYPE};
        try(android.database.Cursor c=getContentResolver().query(children,columns,null,null,null)){
            if(c==null)throw new IOException("Cannot read folder");
            while(c.moveToNext()){
                if(seen.size()>=1000)throw new IOException("Folder limit reached");
                String id=c.getString(0);
                if(DocumentsContract.Document.MIME_TYPE_DIR.equals(c.getString(2))){
                    folder(tree,id,prefix+Transport.safePath(c.getString(1))+"/",seen,depth+1);
                }else if(seen.add(id))stage(DocumentsContract.buildDocumentUriUsingTree(tree,id),prefix);
            }
        }
    }
    String exportId;
    protected void onActivityResult(int code,int result,Intent intent){
        super.onActivityResult(code,result,intent);
        if(result!=RESULT_OK||intent==null||service==null)return;
        if(code==1){
            ClipData clips=intent.getClipData();
            if(clips!=null){for(int i=0;i<clips.getItemCount();i++)stage(clips.getItemAt(i).getUri());}
            else if(intent.getData()!=null)stage(intent.getData());
        }else if(code==3||code==4){
            Uri tree=intent.getData();
            if(tree==null)return;
            LinkService s=service;
            if(code==4){
                try{
                    getContentResolver().takePersistableUriPermission(tree,intent.getFlags()&(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
                    s.prefs.edit().putString("tree",tree.toString()).apply();refresh();
                }catch(Exception error){toast(error);}
                return;
            }
            s.staging(1);
            s.io.execute(()->{
                try{
                    String doc=DocumentsContract.getTreeDocumentId(tree);
                    Uri uri=DocumentsContract.buildDocumentUriUsingTree(tree,doc);
                    try(android.database.Cursor cur=getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
                        if(cur==null||!cur.moveToFirst())throw new IOException("Cannot read folder");
                        folder(tree,doc,Transport.safePath(cur.getString(0))+"/",new HashSet<>(),0);
                    }
                }catch(Exception e){s.failure(e);}finally{s.staging(-1);}
            });
        }else if(code==2&&exportId!=null){
            LinkService s=service;File file=new File(s.root,exportId);
            s.io.execute(()->{
                try(InputStream in=new FileInputStream(file);OutputStream out=getContentResolver().openOutputStream(intent.getData(),"wt")){
                    byte[] buf=new byte[Transport.BUFFER];for(int n;(n=in.read(buf))!=-1;)out.write(buf,0,n);
                }catch(Exception e){s.failure(e);}
            });
        }
    }
    class Actions {
        @JavascriptInterface public void call(String raw){
            runOnUiThread(()->{try{dispatch(new JSONObject(raw));}catch(Exception e){toast(e);}});
        }
    }
    void dispatch(JSONObject data)throws Exception{
        LinkService s=service;if(s==null)return;
        String op=data.getString("action"),id=data.optString("id"),value=data.optString("value");
        JSONObject row=s.record(id);
        switch(op){
          case "refresh":if(s.transport!=null)s.transport.announce(true);refresh();break;
          case "connect":
            s.io.execute(()->{try{s.transport.discover(value);}catch(Exception e){s.failure(e);}});break;
          case "web":
            Uri u=Uri.parse(value);
            if(!Arrays.asList("http","https").contains(u.getScheme())||u.getHost()==null||u.getUserInfo()!=null||
               !u.getPath().matches("/[a-f0-9]{48}/"))return;
            startActivity(new Intent(Intent.ACTION_VIEW,u));break;
          case "settings":
            s.prefs.edit().putString("name",value.trim().isEmpty()?Build.MODEL:value.trim().substring(0,Math.min(value.trim().length(),60)))
              .putBoolean("receive",data.getBoolean("receive")).apply();refresh();break;
          case "notify":
            if(Build.VERSION.SDK_INT>=33)requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},6);break;
          case "folder":case "location":
            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE),op.equals("folder")?3:4);break;
          case "resetLocation":s.prefs.edit().remove("tree").apply();refresh();break;
          case "pick":
            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).setType(value.equals("image")?"image/*":"*/*")
                .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true),1);break;
          case "remove":if(drafts.remove(id)!=null)s.source(id).delete();refresh();break;
          case "send":
            if(s.transport==null||!s.devices.containsKey(id))return;
            if(s.preparingFiles>0||System.currentTimeMillis()-s.devices.get(id).optLong("seen")>=45000){refresh();return;}
            if(!drafts.isEmpty()){
                s.batch(id,drafts.values());
                drafts.clear();
            }else if(!value.trim().isEmpty()){s.send(id,Transport.uuid(),"",value);sharedText="";}
            refresh();break;
          case "answer":
            ArrayBlockingQueue<Boolean> offer=s.pending.get(id);if(offer!=null)offer.offer(data.optBoolean("allow"));break;
          case "pause":if(row!=null&&!row.optBoolean("incoming"))s.stopJob(id);break;
          case "retry":
            if(row!=null&&!row.optBoolean("incoming")&&!s.inFlight(row)&&!row.optString("state").equals("sent"))
                s.send(row.getString("peer"),id,row.optString("name"),row.has("text")?row.getString("text"):null);
            break;
          case "delete":
            if(row!=null&&"received".equals(row.optString("state"))&&!row.has("text")&&id.matches("[a-f0-9-]{36}")){
                File received=new File(s.root,id);
                if(received.exists()&&!received.delete())throw new IOException("Cannot delete file");
                synchronized(s){s.history.remove(id);s.save();}refresh();
            }break;
          case "discard":
            if(row!=null&&!s.inFlight(row)&&!row.optBoolean("incoming")){
                synchronized(s){s.history.remove(id);s.source(id).delete();s.save();}refresh();
            }break;
          case "open":case "share":case "save":
            if(row==null||!row.optString("state").equals("received")||!id.matches("[a-f0-9-]{36}")||row.has("text"))return;
            String name=new File(row.getString("name")).getName();
            Uri uri=new Uri.Builder().scheme("content").authority(Received.AUTH).appendPath(id).appendPath(name).build();
            String mime=getContentResolver().getType(uri);
            if(op.equals("save")){
                exportId=id;
                startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(mime).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,name),2);
            }else{
                Intent i=op.equals("share")?new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM,uri):
                    new Intent(Intent.ACTION_VIEW).setDataAndType(uri,mime);
                i.setClipData(ClipData.newRawUri(name,uri));i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(i,name));
            }break;
        }
    }
}
