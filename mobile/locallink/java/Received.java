package com.locallink.mobile;

import android.content.*;
import android.database.*;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.*;
import java.util.*;

public final class Received extends ContentProvider {
    static final String AUTH="com.locallink.mobile.files";
    public boolean onCreate(){return true;}
    private File file(Uri uri){
        List<String> parts=uri.getPathSegments();
        if(parts.size()!=2||!parts.get(0).matches("[a-f0-9-]{36}"))throw new IllegalArgumentException();
        return new File(new File(getContext().getFilesDir(),"received"),parts.get(0));
    }
    public ParcelFileDescriptor openFile(Uri uri,String mode)throws FileNotFoundException{
        if(!"r".equals(mode))throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(uri),ParcelFileDescriptor.MODE_READ_ONLY);
    }
    public Cursor query(Uri uri,String[] fields,String where,String[] args,String order){
        File f=file(uri);
        if(fields==null)fields=new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE};
        MatrixCursor out=new MatrixCursor(fields);
        MatrixCursor.RowBuilder row=out.newRow();
        for(String field:fields){
            if(OpenableColumns.DISPLAY_NAME.equals(field))row.add(uri.getLastPathSegment());
            else if(OpenableColumns.SIZE.equals(field))row.add(f.length());
            else row.add(null);
        }
        return out;
    }
    public String getType(Uri uri){
        String name=uri.getLastPathSegment();
        String type=MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT));
        return type==null?"application/octet-stream":type;
    }
    public Uri insert(Uri u,ContentValues v){throw new UnsupportedOperationException();}
    public int update(Uri u,ContentValues v,String q,String[] a){throw new UnsupportedOperationException();}
    public int delete(Uri u,String q,String[] a){throw new UnsupportedOperationException();}
}
