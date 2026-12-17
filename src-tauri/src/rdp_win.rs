//! Windows 原生远程桌面控件（mstscax.dll / AtlAxWin）内嵌宿主模块（同 RDCMan.exe 内核）

use crate::hosts::Host;
use std::ffi::c_void;
use std::ptr;
use std::sync::mpsc;
use tauri::{AppHandle, Manager};
use windows::core::{w, BSTR, GUID, HRESULT, PCWSTR, VARIANT};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::System::Com::{
    CoInitializeEx, IDispatch, COINIT_APARTMENTTHREADED, DISPATCH_METHOD, DISPATCH_PROPERTYGET,
    DISPATCH_PROPERTYPUT, DISPPARAMS,
};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, IsIconic, SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE,
    SWP_SHOWWINDOW, SW_HIDE, SW_SHOW, WS_CLIPCHILDREN, WS_EX_TOOLWINDOW, WS_POPUP, WS_VISIBLE,
};

const DISPID_PROPERTYPUT: i32 = -3;

pub struct NativeRdpHandle {
    pub hwnd: isize,
    pub parent_hwnd: isize,
    pub disp_ptr: isize,
    pub host_id: String,
}

unsafe fn str_to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn get_dispid(disp: &IDispatch, name: &str) -> Result<i32, String> {
    let wname = str_to_wide(name);
    let pcw = PCWSTR(wname.as_ptr());
    let mut dispid: i32 = 0;
    disp.GetIDsOfNames(&GUID::zeroed(), &pcw, 1, 0x0409, &mut dispid)
        .map_err(|e| format!("查找 COM 属性 {name} 失败: {e}"))?;
    Ok(dispid)
}

unsafe fn disp_put(disp: &IDispatch, name: &str, mut val: VARIANT) -> Result<(), String> {
    let dispid = get_dispid(disp, name)?;
    let mut named_arg = DISPID_PROPERTYPUT;
    let params = DISPPARAMS {
        rgvarg: &mut val,
        rgdispidNamedArgs: &mut named_arg,
        cArgs: 1,
        cNamedArgs: 1,
    };
    disp.Invoke(
        dispid,
        &GUID::zeroed(),
        0x0409,
        DISPATCH_PROPERTYPUT,
        &params,
        None,
        None,
        None,
    )
    .map_err(|e| format!("设置 COM 属性 {name} 失败: {e}"))
}

unsafe fn disp_get_dispatch(disp: &IDispatch, name: &str) -> Result<IDispatch, String> {
    let dispid = get_dispid(disp, name)?;
    let params = DISPPARAMS::default();
    let mut res = VARIANT::default();
    disp.Invoke(
        dispid,
        &GUID::zeroed(),
        0x0409,
        DISPATCH_PROPERTYGET,
        &params,
        Some(&mut res),
        None,
        None,
    )
    .map_err(|e| format!("读取 COM 属性 {name} 失败: {e}"))?;
    IDispatch::try_from(&res).map_err(|e| format!("转换 COM 对象 {name} 失败: {e}"))
}

unsafe fn disp_call_empty(disp: &IDispatch, name: &str) -> Result<(), String> {
    let dispid = get_dispid(disp, name)?;
    let params = DISPPARAMS::default();
    disp.Invoke(
        dispid,
        &GUID::zeroed(),
        0x0409,
        DISPATCH_METHOD,
        &params,
        None,
        None,
        None,
    )
    .map_err(|e| format!("调用 COM 方法 {name} 失败: {e}"))
}

type AtlAxWinInitFn = unsafe extern "system" fn() -> i32;
type AtlAxGetControlFn = unsafe extern "system" fn(HWND, *mut *mut c_void) -> HRESULT;

pub fn spawn_native_rdp(
    app: &AppHandle,
    host: Host,
    password: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<NativeRdpHandle, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;
    let parent_hwnd = win.hwnd().map_err(|e| format!("获取主窗口句柄失败: {e}"))?;
    let parent_isize = parent_hwnd.0 as isize;
    let host_id = host.id.clone();

    let (tx, rx) = mpsc::channel::<Result<(isize, isize), String>>();

    app.run_on_main_thread(move || {
        let res = unsafe { create_native_inner(parent_isize, &host, &password, x, y, width, height) };
        let _ = tx.send(res);
    })
    .map_err(|e| format!("调度主线程创建原生 RDP 失败: {e}"))?;

    let (hwnd, disp_ptr) = rx
        .recv()
        .map_err(|_| "主线程创建原生 RDP 无响应".to_string())??;

    Ok(NativeRdpHandle {
        hwnd,
        parent_hwnd: parent_isize,
        disp_ptr,
        host_id,
    })
}

unsafe fn create_native_inner(
    parent_isize: isize,
    host: &Host,
    password: &str,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(isize, isize), String> {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);

    let atl = LoadLibraryW(w!("atl.dll"))
        .map_err(|e| format!("加载系统 atl.dll 失败: {e}"))?;
    let init_proc = GetProcAddress(atl, windows::core::s!("AtlAxWinInit"))
        .ok_or_else(|| "未找到 AtlAxWinInit".to_string())?;
    let get_ctrl_proc = GetProcAddress(atl, windows::core::s!("AtlAxGetControl"))
        .ok_or_else(|| "未找到 AtlAxGetControl".to_string())?;

    let atl_init: AtlAxWinInitFn = std::mem::transmute(init_proc);
    let atl_get_ctrl: AtlAxGetControlFn = std::mem::transmute(get_ctrl_proc);
    atl_init();

    let parent = HWND(parent_isize as *mut c_void);
    let clsids = [
        "{8B918B82-7985-4C24-89DF-C33AD2BBFBCD}", // MsRdpClient9NotSafeForScripting
        "{A3BC03A0-041D-42E3-AD22-882B7865C9C5}", // MsRdpClient8NotSafeForScripting
        "{54D38BF7-B1EF-4479-9674-1BD6EA465258}", // MsRdpClient7NotSafeForScripting
        "{7584c670-2274-4efb-b00b-d6aaba6d3850}", // MsRdpClient2NotSafeForScripting
        "MsTscAx.MsTscAx",
    ];

    use windows::core::Interface as _;
    let mut chosen: Option<(HWND, IDispatch)> = None;
    let mut last_err = String::from("未找到可用的系统远程桌面 ActiveX 控件");

    let mut pt = POINT { x, y };
    let _ = ClientToScreen(parent, &mut pt);

    for clsid in clsids {
        let wclsid = str_to_wide(clsid);
        let Ok(h) = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("AtlAxWin"),
            PCWSTR(wclsid.as_ptr()),
            WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN,
            pt.x,
            pt.y,
            width.max(320),
            height.max(240),
            parent,
            None,
            None,
            None,
        ) else {
            continue;
        };
        if h.0.is_null() {
            continue;
        }

        let mut raw_unk: *mut c_void = ptr::null_mut();
        let hr = atl_get_ctrl(h, &mut raw_unk);
        if hr.is_err() || raw_unk.is_null() {
            last_err = format!("获取控件 {clsid} 接口失败: {:?}", hr);
            let _ = DestroyWindow(h);
            continue;
        }
        let unk = windows::core::IUnknown::from_raw(raw_unk);
        let Ok(disp) = unk.cast::<IDispatch>() else {
            let _ = DestroyWindow(h);
            continue;
        };
        if let Err(e) = get_dispid(&disp, "Server") {
            last_err = e;
            let _ = DestroyWindow(h);
            continue;
        }
        chosen = Some((h, disp));
        break;
    }

    let (child_hwnd, disp) = chosen.ok_or(last_err)?;

    let (domain, user) = match host.username.split_once('\\') {
        Some((d, u)) => (Some(d), u),
        None => (None, host.username.as_str()),
    };

    disp_put(&disp, "Server", VARIANT::from(BSTR::from(host.host.as_str())))?;
    disp_put(&disp, "UserName", VARIANT::from(BSTR::from(user)))?;
    if let Some(d) = domain {
        let _ = disp_put(&disp, "Domain", VARIANT::from(BSTR::from(d)));
    }
    disp_put(&disp, "DesktopWidth", VARIANT::from(width.max(640)))?;
    disp_put(&disp, "DesktopHeight", VARIANT::from(height.max(480)))?;
    let _ = disp_put(&disp, "ColorDepth", VARIANT::from(32i32));

    if let Ok(adv) = disp_get_dispatch(&disp, "AdvancedSettings2") {
        let port = if host.port == 0 { 3389 } else { i32::from(host.port) };
        let _ = disp_put(&adv, "RDPPort", VARIANT::from(port));
        let _ = disp_put(&adv, "EnableCredSspSupport", VARIANT::from(true));
        let _ = disp_put(&adv, "AuthenticationLevel", VARIANT::from(0i32));
        let _ = disp_put(&adv, "SmartSizing", VARIANT::from(true));
        if !password.is_empty() {
            let _ = disp_put(&adv, "ClearTextPassword", VARIANT::from(BSTR::from(password)));
        }
    }

    disp_call_empty(&disp, "Connect").map_err(|e| {
        let _ = DestroyWindow(child_hwnd);
        e
    })?;

    let _ = SetWindowPos(
        child_hwnd,
        HWND_TOP,
        pt.x,
        pt.y,
        width.max(320),
        height.max(240),
        SWP_SHOWWINDOW | SWP_NOACTIVATE,
    );

    let disp_ptr = disp.into_raw() as isize;
    Ok((child_hwnd.0 as isize, disp_ptr))
}

pub fn set_native_rdp_bounds(
    app: &AppHandle,
    hwnd: isize,
    parent_hwnd: isize,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    visible: bool,
) {
    let _ = app.run_on_main_thread(move || unsafe {
        let h = HWND(hwnd as *mut c_void);
        let parent = HWND(parent_hwnd as *mut c_void);
        if visible && !IsIconic(parent).as_bool() {
            let mut pt = POINT { x, y };
            let _ = ClientToScreen(parent, &mut pt);
            let _ = SetWindowPos(
                h,
                HWND_TOP,
                pt.x,
                pt.y,
                width.max(100),
                height.max(100),
                SWP_SHOWWINDOW | SWP_NOACTIVATE,
            );
            let _ = ShowWindow(h, SW_SHOW);
        } else {
            let _ = ShowWindow(h, SW_HIDE);
        }
    });
}

pub fn update_native_rdp_resolution(app: &AppHandle, disp_ptr: isize, width: i32, height: i32) {
    if disp_ptr == 0 || width < 320 || height < 240 {
        return;
    }
    let w = (width as u32).clamp(640, 3840);
    let h = (height as u32).clamp(480, 2160);
    let _ = app.run_on_main_thread(move || unsafe {
        use windows::core::Interface as _;
        let disp = IDispatch::from_raw(disp_ptr as *mut c_void);
        let disp_ref = disp.clone();
        // 避免 Drop 时误释放仍在使用的 disp_ptr
        std::mem::forget(disp);

        if let Ok(dispid) = get_dispid(&disp_ref, "UpdateSessionDisplaySettings") {
            let mut args = [
                VARIANT::from(100u32),
                VARIANT::from(100u32),
                VARIANT::from(0u32),
                VARIANT::from(h),
                VARIANT::from(w),
                VARIANT::from(h),
                VARIANT::from(w),
            ];
            let params = DISPPARAMS {
                rgvarg: args.as_mut_ptr(),
                rgdispidNamedArgs: ptr::null_mut(),
                cArgs: args.len() as u32,
                cNamedArgs: 0,
            };
            let _ = disp_ref.Invoke(
                dispid,
                &GUID::zeroed(),
                0x0409,
                DISPATCH_METHOD,
                &params,
                None,
                None,
                None,
            );
        }
    });
}

pub fn close_native_rdp(app: &AppHandle, hwnd: isize, disp_ptr: isize) {
    let _ = app.run_on_main_thread(move || unsafe {
        if disp_ptr != 0 {
            use windows::core::Interface as _;
            let disp = IDispatch::from_raw(disp_ptr as *mut c_void);
            let _ = disp_call_empty(&disp, "Disconnect");
            drop(disp);
        }
        if hwnd != 0 {
            let _ = DestroyWindow(HWND(hwnd as *mut c_void));
        }
    });
}
