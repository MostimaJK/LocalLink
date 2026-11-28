// Windows x64, from an x64 Native Tools prompt:
// cl /nologo /O1 /GS- /LD sequence.c /link /NODEFAULTLIB /NOENTRY kernel32.lib user32.lib /OUT:sequence.node
// Resolve the two stable Node-API functions from the Electron host executable.
#include <windows.h>
#include <stdint.h>
typedef void *handle;
typedef int (__cdecl *make_uint)(handle,uint32_t,handle *);
typedef handle (__cdecl *callback)(handle,handle);
typedef int (__cdecl *make_fn)(handle,const char *,size_t,callback,void *,handle *);
static make_uint make_number;
static handle __cdecl sequence(handle env,handle info) {
    handle result=NULL;
    make_number(env, GetClipboardSequenceNumber(), &result);
    return result;
}
__declspec(dllexport) handle __cdecl napi_register_module_v1(handle env,handle exports) {
    HMODULE host=GetModuleHandleW(NULL);
    make_fn create=(make_fn)GetProcAddress(host,"napi_create_function");
    make_number=(make_uint)GetProcAddress(host,"napi_create_uint32");
    handle result=NULL;
    if(create && make_number)create(env,"sequence",8,sequence,NULL,&result);
    return result;
}
