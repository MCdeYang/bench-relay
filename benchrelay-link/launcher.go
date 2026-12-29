package main

import (
	"bufio"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
)

//go:embed app.mjs session.mjs ssh-session.mjs telnet-session.mjs scp.mjs hints.mjs coordinator.mjs mcp.mjs interface.html
var assets embed.FS

func message(text string) {
	p, _ := syscall.UTF16PtrFromString(text)
	t, _ := syscall.UTF16PtrFromString("BenchRelay Link")
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(t)), 0x10)
}

func findNode() string {
	choices := []string{}
	if p, e := exec.LookPath("node.exe"); e == nil {
		choices = append(choices, p)
	}
	for _, dir := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)")} {
		if dir != "" {
			choices = append(choices, filepath.Join(dir, "nodejs", "node.exe"))
		}
	}
	for _, p := range choices {
		c := exec.Command(p, "--version")
		c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		out, e := c.Output()
		if e != nil {
			continue
		}
		version := strings.TrimPrefix(strings.TrimSpace(string(out)), "v")
		major, _ := strconv.Atoi(strings.Split(version, ".")[0])
		if major >= 20 {
			return p
		}
	}
	return ""
}

func enableDPIAwareness() {
	user32 := syscall.NewLazyDLL("user32.dll")
	if proc := user32.NewProc("SetProcessDpiAwarenessContext"); proc.Find() == nil {
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
		if r, _, _ := proc.Call(^uintptr(3)); r != 0 {
			return
		}
	}
	if shcore := syscall.NewLazyDLL("shcore.dll"); shcore.Load() == nil {
		if proc := shcore.NewProc("SetProcessDpiAwareness"); proc.Find() == nil {
			if r, _, _ := proc.Call(2); r == 0 {
				return
			}
		}
	}
	if proc := user32.NewProc("SetProcessDPIAware"); proc.Find() == nil {
		proc.Call()
	}
}

func scaleWindowSize(w, h int) (uint, uint) {
	user32 := syscall.NewLazyDLL("user32.dll")
	dpi := 96
	if proc := user32.NewProc("GetDpiForSystem"); proc.Find() == nil {
		if d, _, _ := proc.Call(); d > 0 {
			dpi = int(d)
		}
	}
	sw := w * dpi / 96
	sh := h * dpi / 96
	getMetric := user32.NewProc("GetSystemMetrics")
	if scrW, _, _ := getMetric.Call(0); scrW > 0 && sw > int(scrW)*92/100 {
		sw = int(scrW) * 92 / 100
	}
	if scrH, _, _ := getMetric.Call(1); scrH > 0 && sh > int(scrH)*90/100 {
		sh = int(scrH) * 90 / 100
	}
	return uint(sw), uint(sh)
}

func setWindowIcons(hwnd uintptr, iconPath string) {
	ip, e := syscall.UTF16PtrFromString(iconPath)
	if e != nil {
		return
	}
	user := syscall.NewLazyDLL("user32.dll")
	getMetric := user.NewProc("GetSystemMetrics")
	loadImage := user.NewProc("LoadImageW")
	sendMsg := user.NewProc("SendMessageW")

	smW, _, _ := getMetric.Call(49) // SM_CXSMICON
	smH, _, _ := getMetric.Call(50) // SM_CYSMICON
	if smW == 0 {
		smW, smH = 16, 16
	}
	lgW, _, _ := getMetric.Call(11) // SM_CXICON
	lgH, _, _ := getMetric.Call(12) // SM_CYICON
	if lgW == 0 {
		lgW, lgH = 32, 32
	}

	hSmall, _, _ := loadImage.Call(0, uintptr(unsafe.Pointer(ip)), 1, smW, smH, 0x0010)
	if hSmall != 0 {
		sendMsg.Call(hwnd, 0x0080, 0, hSmall)
	}
	hBig, _, _ := loadImage.Call(0, uintptr(unsafe.Pointer(ip)), 1, lgW, lgH, 0x0010)
	if hBig != 0 {
		sendMsg.Call(hwnd, 0x0080, 1, hBig)
	}
}

func resolveIconPath(local string) string {
	if exe, err := os.Executable(); err == nil {
		candidate := filepath.Join(filepath.Dir(exe), "benchrelay.ico")
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return filepath.Join(local, "Programs", "BenchRelayLinkClean", "benchrelay.ico")
}

func run() error {
	runtime.LockOSThread()
	version, err := webviewloader.GetInstalledVersion()
	if err != nil || version == "" {
		return fmt.Errorf("未检测到 Microsoft Edge WebView2 Runtime。\n请先从 https://developer.microsoft.com/microsoft-edge/webview2/ 安装后再打开 BenchRelay Link。")
	}
	node := findNode()
	if node == "" {
		return fmt.Errorf("需要 Node.js 20 或更高版本。\n请从 https://nodejs.org/en/download 安装后重新打开 BenchRelay Link。")
	}
	local := os.Getenv("LOCALAPPDATA")
	if local == "" {
		return fmt.Errorf("无法读取 LOCALAPPDATA 环境变量。")
	}

	names := []string{"app.mjs", "session.mjs", "ssh-session.mjs", "telnet-session.mjs", "scp.mjs", "hints.mjs", "coordinator.mjs", "mcp.mjs", "interface.html"}
	h := sha256.New()
	for _, name := range names {
		b, e := assets.ReadFile(name)
		if e != nil {
			return e
		}
		h.Write(b)
	}
	folder := filepath.Join(local, "BenchRelayClean", "runtime", hex.EncodeToString(h.Sum(nil))[:16])
	if e := os.MkdirAll(folder, 0700); e != nil {
		return e
	}
	for _, name := range names {
		b, e := assets.ReadFile(name)
		if e != nil {
			return e
		}
		dest := filepath.Join(folder, name)
		if existing, e := os.ReadFile(dest); e == nil && string(existing) == string(b) {
			continue
		}
		tmp := dest + ".new"
		if e = os.WriteFile(tmp, b, 0600); e != nil {
			return e
		}
		if e = os.Rename(tmp, dest); e != nil {
			return e
		}
	}

	// Publish stable MCP entry script at %LOCALAPPDATA%\BenchRelayClean\mcp\benchrelay-mcp.mjs
	if mcpBytes, e := assets.ReadFile("mcp.mjs"); e == nil {
		mcpDir := filepath.Join(local, "BenchRelayClean", "mcp")
		if os.MkdirAll(mcpDir, 0700) == nil {
			mcpDest := filepath.Join(mcpDir, "benchrelay-mcp.mjs")
			if existing, err := os.ReadFile(mcpDest); err != nil || string(existing) != string(mcpBytes) {
				tmp := mcpDest + ".new"
				if os.WriteFile(tmp, mcpBytes, 0600) == nil {
					_ = os.Rename(tmp, mcpDest)
				}
			}
		}
	}

	cmd := exec.Command(node, filepath.Join(folder, "app.mjs"))
	cmd.Dir = folder
	env := append(
		os.Environ(),
		"BENCHRELAY_TEST_URL=1",
		"BENCHRELAY_MANAGED=1",
		"BENCHRELAY_PARENT_PID="+strconv.Itoa(os.Getpid()),
	)
	if exe, exeErr := os.Executable(); exeErr == nil && exe != "" {
		env = append(env, "BENCHRELAY_EXE="+exe)
	}
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, e := cmd.StdoutPipe()
	if e != nil {
		return e
	}
	if e = cmd.Start(); e != nil {
		return e
	}
	defer func() {
		cmd.Process.Kill()
		cmd.Wait()
	}()

	ready := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(out)
		if scanner.Scan() {
			ready <- strings.TrimSpace(scanner.Text())
		} else {
			ready <- ""
		}
	}()

	var url string
	select {
	case url = <-ready:
	case <-time.After(15 * time.Second):
		return fmt.Errorf("本地应用服务启动超时，请重试。")
	}
	if !strings.HasPrefix(url, "http://127.0.0.1:") {
		return fmt.Errorf("本地应用服务返回了无效地址。")
	}

	winW, winH := scaleWindowSize(1080, 740)
	minW, minH := scaleWindowSize(820, 580)
	view := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  filepath.Join(local, "BenchRelayClean", "WebView"),
		WindowOptions: webview2.WindowOptions{
			Title:  "BenchRelay Link",
			Width:  winW,
			Height: winH,
			IconId: 1,
			Center: true,
		},
	})
	if view == nil {
		return fmt.Errorf("无法创建 WebView2 应用窗口。")
	}
	defer view.Destroy()

	iconPath := resolveIconPath(local)
	setWindowIcons(uintptr(view.Window()), iconPath)
	view.SetSize(int(minW), int(minH), webview2.HintMin)

	tray := newTrayController(uintptr(view.Window()), iconPath, true, func(targetView string) {
		view.Dispatch(func() {
			view.Eval(fmt.Sprintf("if(typeof switchView==='function')switchView(%q)", targetView))
		})
	})
	defer tray.removeIcon()

	_ = view.Bind("benchrelayHideToTray", func() {
		view.Dispatch(func() { tray.hideToTray() })
	})
	_ = view.Bind("benchrelayQuitApp", func() {
		view.Dispatch(func() { tray.quit() })
	})
	_ = view.Bind("benchrelaySetCloseToTray", func(enabled bool) {
		tray.setCloseToTray(enabled)
	})

	view.Navigate(url)
	view.Run()
	return nil
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--conpty" {
		code, err := runConpty(os.Args[2:])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(code)
	}
	enableDPIAwareness()
	if os.Getenv("BENCHRELAY_ALLOW_MULTI") != "1" {
		hMutex, alreadyRunning := checkSingleInstance()
		if alreadyRunning {
			if hMutex != 0 {
				_ = syscall.CloseHandle(syscall.Handle(hMutex))
			}
			return
		}
		if hMutex != 0 {
			defer syscall.CloseHandle(syscall.Handle(hMutex))
		}
	}
	if e := run(); e != nil {
		message(e.Error())
	}
}
