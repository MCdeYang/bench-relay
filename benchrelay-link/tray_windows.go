//go:build windows

package main

import (
	"path/filepath"
	"sync"
	"syscall"
	"unsafe"
)

const (
	swHide          = 0
	swShow          = 5
	swRestore       = 9
	gwlpWndProc     = -4
	wmNull          = 0x0000
	wmDestroy       = 0x0002
	wmClose         = 0x0010
	wmContextMenu   = 0x007B
	wmLButtonUp     = 0x0202
	wmLButtonDblClk = 0x0203
	wmRButtonUp     = 0x0205
	wmApp           = 0x8000
	wmTrayCallback  = wmApp + 101

	nimAdd    = 0x00000000
	nimModify = 0x00000001
	nimDelete = 0x00000002

	nifMessage = 0x00000001
	nifIcon    = 0x00000002
	nifTip     = 0x00000004
	nifInfo    = 0x00000010
	niifInfo   = 0x00000001

	mfString    = 0x00000000
	mfSeparator = 0x00000800

	tpmRightButton = 0x0002
	tpmReturnCmd   = 0x0100
	tpmNoNotify    = 0x0080

	trayMenuShow     = 1001
	trayMenuSsh      = 1002
	trayMenuSerial   = 1003
	trayMenuTelnet   = 1004
	trayMenuQuit     = 1009
	trayIconID       = 1
	errorAlreadyEx   = 183
	imageIcon        = 1
	lrLoadFromFile   = 0x0010
	lrShared         = 0x00008000
	trayClassName    = "webview"
	trayWindowTitle  = "BenchRelay Link"
	trayMutexName    = "Local\\BenchRelayLinkSingletonV1"
)

type pointW struct {
	X int32
	Y int32
}

type guidW struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

type notifyIconDataW struct {
	CbSize           uint32
	HWnd             uintptr
	UID              uint32
	UFlags           uint32
	UCallbackMessage uint32
	HIcon            uintptr
	SzTip            [128]uint16
	DwState          uint32
	DwStateMask      uint32
	SzInfo           [256]uint16
	UVersion         uint32
	SzInfoTitle      [64]uint16
	DwInfoFlags      uint32
	GuidItem         guidW
	HBalloonIcon     uintptr
}

var (
	user32DLL      = syscall.NewLazyDLL("user32.dll")
	shell32DLL     = syscall.NewLazyDLL("shell32.dll")
	kernel32DLL    = syscall.NewLazyDLL("kernel32.dll")

	procShowWindow         = user32DLL.NewProc("ShowWindow")
	procIsIconic           = user32DLL.NewProc("IsIconic")
	procIsWindowVisible    = user32DLL.NewProc("IsWindowVisible")
	procSetForegroundWnd   = user32DLL.NewProc("SetForegroundWindow")
	procSetWindowLongPtrW  = user32DLL.NewProc("SetWindowLongPtrW")
	procCallWindowProcW    = user32DLL.NewProc("CallWindowProcW")
	procPostMessageW       = user32DLL.NewProc("PostMessageW")
	procFindWindowW        = user32DLL.NewProc("FindWindowW")
	procRegisterWindowMsgW = user32DLL.NewProc("RegisterWindowMessageW")
	procCreatePopupMenu    = user32DLL.NewProc("CreatePopupMenu")
	procAppendMenuW        = user32DLL.NewProc("AppendMenuW")
	procSetMenuDefaultItem = user32DLL.NewProc("SetMenuDefaultItem")
	procTrackPopupMenu     = user32DLL.NewProc("TrackPopupMenu")
	procDestroyMenu        = user32DLL.NewProc("DestroyMenu")
	procGetCursorPos       = user32DLL.NewProc("GetCursorPos")
	procLoadImageW         = user32DLL.NewProc("LoadImageW")
	procLoadIconW          = user32DLL.NewProc("LoadIconW")
	procShellNotifyIconW   = shell32DLL.NewProc("Shell_NotifyIconW")
	procCreateMutexW       = kernel32DLL.NewProc("CreateMutexW")
	procGetModuleHandleW   = kernel32DLL.NewProc("GetModuleHandleW")
	procGetCurrentProcess  = kernel32DLL.NewProc("GetCurrentProcess")
	procSetProcessWSSize   = kernel32DLL.NewProc("SetProcessWorkingSetSize")
)

var (
	wmTaskbarCreated uintptr
	wmRestoreMsg     uintptr
	wmQuitMsg        uintptr
	trayMgr          *trayController
)

type trayController struct {
	mu          sync.Mutex
	hwnd        uintptr
	origWndProc uintptr
	hIcon       uintptr
	iconAdded   bool
	exiting     bool
	closeToTray bool
	balloonShown bool
	onNavigate  func(view string)
}

func initWindowMessages() {
	if wmTaskbarCreated == 0 {
		p, _ := syscall.UTF16PtrFromString("TaskbarCreated")
		r, _, _ := procRegisterWindowMsgW.Call(uintptr(unsafe.Pointer(p)))
		wmTaskbarCreated = r
	}
	if wmRestoreMsg == 0 {
		p, _ := syscall.UTF16PtrFromString("BenchRelayLinkRestoreWindowV1")
		r, _, _ := procRegisterWindowMsgW.Call(uintptr(unsafe.Pointer(p)))
		wmRestoreMsg = r
	}
	if wmQuitMsg == 0 {
		p, _ := syscall.UTF16PtrFromString("BenchRelayLinkQuitWindowV1")
		r, _, _ := procRegisterWindowMsgW.Call(uintptr(unsafe.Pointer(p)))
		wmQuitMsg = r
	}
}

func checkSingleInstance() (uintptr, bool) {
	initWindowMessages()
	mName, _ := syscall.UTF16PtrFromString(trayMutexName)
	h, _, err := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(mName)))
	if errno, ok := err.(syscall.Errno); ok && errno == errorAlreadyEx {
		cls, _ := syscall.UTF16PtrFromString(trayClassName)
		ttl, _ := syscall.UTF16PtrFromString(trayWindowTitle)
		existing, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(cls)), uintptr(unsafe.Pointer(ttl)))
		if existing != 0 && wmRestoreMsg != 0 {
			procPostMessageW.Call(existing, wmRestoreMsg, 0, 0)
		}
		return h, true
	}
	return h, false
}

func copyUTF16Fixed(dst []uint16, s string) {
	u := syscall.StringToUTF16(s)
	n := len(u)
	if n > len(dst) {
		n = len(dst)
		u[n-1] = 0
	}
	copy(dst[:n], u[:n])
}

func loadTrayIcon(iconPath string) uintptr {
	if iconPath != "" {
		ip, e := syscall.UTF16PtrFromString(filepath.Clean(iconPath))
		if e == nil {
			h, _, _ := procLoadImageW.Call(0, uintptr(unsafe.Pointer(ip)), imageIcon, 16, 16, lrLoadFromFile)
			if h != 0 {
				return h
			}
		}
	}
	hMod, _, _ := procGetModuleHandleW.Call(0)
	h, _, _ := procLoadImageW.Call(hMod, 1, imageIcon, 16, 16, lrShared)
	if h != 0 {
		return h
	}
	h, _, _ = procLoadIconW.Call(hMod, 1)
	return h
}

func trimWorkingSet() {
	hProc, _, _ := procGetCurrentProcess.Call()
	if hProc != 0 {
		neg := ^uintptr(0)
		procSetProcessWSSize.Call(hProc, neg, neg)
	}
}

func newTrayController(hwnd uintptr, iconPath string, closeToTray bool, onNavigate func(view string)) *trayController {
	initWindowMessages()
	tc := &trayController{
		hwnd:        hwnd,
		hIcon:       loadTrayIcon(iconPath),
		closeToTray: closeToTray,
		onNavigate:  onNavigate,
	}
	trayMgr = tc
	tc.addIcon()
	cb := syscall.NewCallback(trayWndProc)
	orig, _, _ := procSetWindowLongPtrW.Call(hwnd, ^uintptr(3), cb) // -4 = GWLP_WNDPROC
	tc.origWndProc = orig
	return tc
}

func (tc *trayController) makeNID(flags uint32) notifyIconDataW {
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = tc.hwnd
	nid.UID = trayIconID
	nid.UFlags = flags
	nid.UCallbackMessage = wmTrayCallback
	nid.HIcon = tc.hIcon
	copyUTF16Fixed(nid.SzTip[:], "BenchRelay Link · 后台运行中（点击打开）")
	return nid
}

func (tc *trayController) addIcon() {
	nid := tc.makeNID(nifMessage | nifIcon | nifTip)
	r, _, _ := procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
	if r != 0 {
		tc.iconAdded = true
	}
}

func (tc *trayController) removeIcon() {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	if !tc.iconAdded {
		return
	}
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = tc.hwnd
	nid.UID = trayIconID
	procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))
	tc.iconAdded = false
}

func (tc *trayController) showBalloon(title, body string) {
	nid := tc.makeNID(nifInfo)
	nid.DwInfoFlags = niifInfo
	copyUTF16Fixed(nid.SzInfoTitle[:], title)
	copyUTF16Fixed(nid.SzInfo[:], body)
	procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
}

func (tc *trayController) setCloseToTray(v bool) {
	tc.mu.Lock()
	tc.closeToTray = v
	tc.mu.Unlock()
}

func (tc *trayController) isCloseToTray() bool {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return tc.closeToTray
}

func (tc *trayController) hideToTray() {
	tc.mu.Lock()
	exiting := tc.exiting
	shown := tc.balloonShown
	if !shown {
		tc.balloonShown = true
	}
	tc.mu.Unlock()
	if exiting {
		return
	}
	if !tc.iconAdded {
		tc.addIcon()
	}
	procShowWindow.Call(tc.hwnd, swHide)
	trimWorkingSet()
	if !shown {
		tc.showBalloon("BenchRelay Link 已最小化到托盘", "服务正在后台轻量运行，所有 MobaXterm 会话不受影响。单击托盘图标可重新打开。")
	}
}

func (tc *trayController) restore(targetView string) {
	iconic, _, _ := procIsIconic.Call(tc.hwnd)
	visible, _, _ := procIsWindowVisible.Call(tc.hwnd)
	if iconic != 0 {
		procShowWindow.Call(tc.hwnd, swRestore)
	} else if visible == 0 {
		procShowWindow.Call(tc.hwnd, swShow)
	} else {
		procShowWindow.Call(tc.hwnd, swShow)
	}
	procSetForegroundWnd.Call(tc.hwnd)
	if targetView != "" && tc.onNavigate != nil {
		tc.onNavigate(targetView)
	}
}

func (tc *trayController) quit() {
	tc.mu.Lock()
	tc.exiting = true
	tc.mu.Unlock()
	tc.removeIcon()
	procPostMessageW.Call(tc.hwnd, wmClose, 0, 0)
}

func (tc *trayController) showContextMenu() {
	hMenu, _, _ := procCreatePopupMenu.Call()
	if hMenu == 0 {
		return
	}
	defer procDestroyMenu.Call(hMenu)

	addItem := func(id uintptr, label string) {
		p, _ := syscall.UTF16PtrFromString(label)
		procAppendMenuW.Call(hMenu, mfString, id, uintptr(unsafe.Pointer(p)))
	}
	addSep := func() {
		procAppendMenuW.Call(hMenu, mfSeparator, 0, 0)
	}

	addItem(trayMenuShow, "打开主界面")
	addSep()
	addItem(trayMenuSsh, "SSH && SCP 工作台")
	addItem(trayMenuSerial, "Serial 串口连接")
	addItem(trayMenuTelnet, "Telnet 连接")
	addSep()
	addItem(trayMenuQuit, "退出 BenchRelay Link")

	procSetMenuDefaultItem.Call(hMenu, trayMenuShow, 0)

	var pt pointW
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	procSetForegroundWnd.Call(tc.hwnd)
	cmd, _, _ := procTrackPopupMenu.Call(
		hMenu,
		tpmReturnCmd|tpmNoNotify|tpmRightButton,
		uintptr(pt.X),
		uintptr(pt.Y),
		0,
		tc.hwnd,
		0,
	)
	procPostMessageW.Call(tc.hwnd, wmNull, 0, 0)

	switch cmd {
	case trayMenuShow:
		tc.restore("")
	case trayMenuSsh:
		tc.restore("ssh")
	case trayMenuSerial:
		tc.restore("workspace")
	case trayMenuTelnet:
		tc.restore("telnet")
	case trayMenuQuit:
		tc.quit()
	}
}

func trayWndProc(hwnd, msg, wp, lp uintptr) uintptr {
	tc := trayMgr
	if tc == nil {
		return 0
	}
	if wmTaskbarCreated != 0 && msg == wmTaskbarCreated {
		tc.iconAdded = false
		tc.addIcon()
		return 0
	}
	if wmRestoreMsg != 0 && msg == wmRestoreMsg {
		tc.restore("")
		return 0
	}
	if wmQuitMsg != 0 && msg == wmQuitMsg {
		tc.quit()
		return 0
	}
	switch msg {
	case wmClose:
		tc.mu.Lock()
		shouldHide := !tc.exiting && tc.closeToTray
		tc.mu.Unlock()
		if shouldHide {
			tc.hideToTray()
			return 0
		}
		tc.removeIcon()
	case wmDestroy:
		tc.removeIcon()
	case wmTrayCallback:
		event := uint32(lp & 0xFFFF)
		switch event {
		case wmLButtonUp, wmLButtonDblClk:
			tc.restore("")
			return 0
		case wmRButtonUp, wmContextMenu:
			tc.showContextMenu()
			return 0
		}
	}
	return callOrigWndProc(tc.origWndProc, hwnd, msg, wp, lp)
}

func callOrigWndProc(orig, hwnd, msg, wp, lp uintptr) uintptr {
	r, _, _ := procCallWindowProcW.Call(orig, hwnd, msg, wp, lp)
	return r
}
