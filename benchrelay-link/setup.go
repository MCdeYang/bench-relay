package main

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
)

//go:embed BenchRelay-Link.exe benchrelay.ico third-party-licenses.txt setup.html
var payload embed.FS

const (
	product     = "BenchRelayLinkClean"
	appVersion  = "0.2.0"
	displayName = "BenchRelay Link"
)

func quiet() bool {
	for _, a := range os.Args[1:] {
		if a == "--silent" {
			return true
		}
	}
	return false
}

func hasArg(v string) bool {
	for _, a := range os.Args[1:] {
		if a == v {
			return true
		}
	}
	return false
}

func dialog(text, title string, flags uintptr) uintptr {
	p, _ := syscall.UTF16PtrFromString(text)
	t, _ := syscall.UTF16PtrFromString(title)
	r, _, _ := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(t)), flags)
	return r
}

func command(name string, args ...string) error {
	c := exec.Command(name, args...)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, e := c.CombinedOutput()
	if e != nil {
		return fmt.Errorf("%s: %v: %s", name, e, strings.TrimSpace(string(out)))
	}
	return nil
}

func atomicWrite(dest string, data []byte) error {
	tmp := dest + ".new"
	if e := os.WriteFile(tmp, data, 0600); e != nil {
		return e
	}
	if e := os.Rename(tmp, dest); e != nil {
		os.Remove(tmp)
		return e
	}
	return nil
}

func copyFile(src, dst string) error {
	input, e := os.Open(src)
	if e != nil {
		return e
	}
	defer input.Close()
	temp := dst + ".new"
	output, e := os.Create(temp)
	if e != nil {
		return e
	}
	_, e = io.Copy(output, input)
	if e == nil {
		e = output.Sync()
	}
	if z := output.Close(); e == nil {
		e = z
	}
	if e != nil {
		os.Remove(temp)
		return e
	}
	if e = os.Rename(temp, dst); e != nil {
		os.Remove(temp)
	}
	return e
}

func findNodeVersion() string {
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
		ver := strings.TrimSpace(string(out))
		major, _ := strconv.Atoi(strings.Split(strings.TrimPrefix(ver, "v"), ".")[0])
		if major >= 20 {
			return ver
		}
	}
	return ""
}

func createShortcut(shortcutPath, target, icon string) error {
	if e := os.MkdirAll(filepath.Dir(shortcutPath), 0700); e != nil {
		return e
	}
	script := "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:BR_SHORTCUT);$s.TargetPath=$env:BR_TARGET;$s.WorkingDirectory=[IO.Path]::GetDirectoryName($env:BR_TARGET);$s.IconLocation=$env:BR_ICON;$s.Save()"
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Env = append(os.Environ(), "BR_SHORTCUT="+shortcutPath, "BR_TARGET="+target, "BR_ICON="+icon)
	if out, e := cmd.CombinedOutput(); e != nil {
		return fmt.Errorf("无法创建快捷方式: %v %s", e, string(out))
	}
	return nil
}

func desktopDir() string {
	profile := os.Getenv("USERPROFILE")
	if profile != "" {
		return filepath.Join(profile, "Desktop")
	}
	return ""
}

type installPaths struct {
	dir             string
	executable      string
	icon            string
	licenses        string
	marker          string
	cacheDir        string
	uninstaller     string
	shortcut        string
	legacyShortcut  string
	desktopShortcut string
	regKey          string
}

func resolvePaths() (installPaths, error) {
	local, roaming := os.Getenv("LOCALAPPDATA"), os.Getenv("APPDATA")
	if local == "" || roaming == "" {
		return installPaths{}, fmt.Errorf("Windows 用户配置目录不可用")
	}
	dir := filepath.Join(local, "Programs", product)
	cacheDir := filepath.Join(local, "BenchRelayClean", "Installer")
	key := "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\BenchRelayLinkClean"
	if os.Getenv("BENCHRELAY_INSTALL_TEST") == "1" {
		key += "Test"
		suffix := os.Getenv("BENCHRELAY_TEST_SUFFIX")
		if len(suffix) > 24 {
			return installPaths{}, fmt.Errorf("Invalid test suffix")
		}
		for _, ch := range suffix {
			if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9') {
				return installPaths{}, fmt.Errorf("Invalid test suffix")
			}
		}
		key += suffix
	}
	desk := desktopDir()
	var deskShortcut string
	if desk != "" {
		deskShortcut = filepath.Join(desk, "BenchRelay Link.lnk")
	}
	return installPaths{
		dir:             dir,
		executable:      filepath.Join(dir, "BenchRelay-Link.exe"),
		icon:            filepath.Join(dir, "benchrelay.ico"),
		licenses:        filepath.Join(dir, "third-party-licenses.txt"),
		marker:          filepath.Join(dir, ".benchrelay-owned"),
		cacheDir:        cacheDir,
		uninstaller:     filepath.Join(cacheDir, "Uninstall.exe"),
		shortcut:        filepath.Join(roaming, "Microsoft", "Windows", "Start Menu", "Programs", "BenchRelay Link.lnk"),
		legacyShortcut:  filepath.Join(roaming, "Microsoft", "Windows", "Start Menu", "Programs", "BenchRelay Link Clean.lnk"),
		desktopShortcut: deskShortcut,
		regKey:          key,
	}, nil
}

func isOwned(p installPaths) bool {
	b, e := os.ReadFile(p.marker)
	return e == nil && string(b) == "BenchRelayLinkClean-v1"
}

func performInstall(p installPaths, withStartMenu, withDesktop bool) error {
	if s, e := os.Stat(p.dir); e == nil && s.IsDir() && !isOwned(p) {
		return fmt.Errorf("目标目录已存在且非有效的 BenchRelay Link 安装目录: %s", p.dir)
	}
	if e := os.MkdirAll(p.dir, 0700); e != nil {
		return e
	}
	if e := os.MkdirAll(p.cacheDir, 0700); e != nil {
		return e
	}
	for _, item := range []struct{ name, dest string }{
		{"BenchRelay-Link.exe", p.executable},
		{"benchrelay.ico", p.icon},
		{"third-party-licenses.txt", p.licenses},
	} {
		data, e := payload.ReadFile(item.name)
		if e != nil {
			return e
		}
		if e = atomicWrite(item.dest, data); e != nil {
			return fmt.Errorf("无法写入 %s，请先关闭正在运行的 BenchRelay Link 后重试: %v", item.name, e)
		}
	}
	if e := atomicWrite(p.marker, []byte("BenchRelayLinkClean-v1")); e != nil {
		return e
	}
	self, e := os.Executable()
	if e != nil {
		return e
	}
	if !strings.EqualFold(self, p.uninstaller) {
		if e = copyFile(self, p.uninstaller); e != nil {
			return e
		}
	}
	os.Remove(p.legacyShortcut)
	if withStartMenu {
		if e = createShortcut(p.shortcut, p.executable, p.icon); e != nil {
			return e
		}
	}
	if withDesktop && p.desktopShortcut != "" {
		if e = createShortcut(p.desktopShortcut, p.executable, p.icon); e != nil {
			return e
		}
	}
	values := [][2]string{
		{"DisplayName", displayName},
		{"DisplayVersion", appVersion},
		{"Publisher", "BenchRelay"},
		{"InstallLocation", p.dir},
		{"DisplayIcon", p.icon},
		{"UninstallString", string(rune(34)) + p.uninstaller + string(rune(34)) + " --uninstall"},
	}
	for _, v := range values {
		if e = command("reg.exe", "add", p.regKey, "/v", v[0], "/t", "REG_SZ", "/d", v[1], "/f"); e != nil {
			return e
		}
	}
	return nil
}

func performUninstall(p installPaths) error {
	if !isOwned(p) {
		return fmt.Errorf("未能验证安装归属权，未删除任何文件。")
	}
	if !quiet() && dialog("确定要卸载 BenchRelay Link 应用程序并移除快捷方式吗？个人配置与历史记录将保留。", "卸载 BenchRelay Link", 0x24) != 6 {
		return nil
	}
	for _, item := range []string{p.executable, p.icon, p.licenses, p.shortcut, p.legacyShortcut, p.desktopShortcut, p.marker} {
		if item == "" {
			continue
		}
		if e := os.Remove(item); e != nil && !os.IsNotExist(e) {
			return e
		}
	}
	if e := command("reg.exe", "delete", p.regKey, "/f"); e != nil {
		return e
	}
	os.Remove(p.dir)
	if !quiet() {
		dialog("BenchRelay Link 已卸载。用户配置和缓存卸载程序已保留。", "卸载完成", 0x40)
	}
	return nil
}

func randomToken() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func enableDPIAwareness() {
	user32 := syscall.NewLazyDLL("user32.dll")
	if proc := user32.NewProc("SetProcessDpiAwarenessContext"); proc.Find() == nil {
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

func setSetupIcon(hwnd uintptr, icoData []byte) {
	tmpFile, err := os.CreateTemp("", "br-setup-*.ico")
	if err != nil {
		return
	}
	name := tmpFile.Name()
	_, _ = tmpFile.Write(icoData)
	tmpFile.Close()
	defer os.Remove(name)

	ip, e := syscall.UTF16PtrFromString(name)
	if e != nil {
		return
	}
	user := syscall.NewLazyDLL("user32.dll")
	loadImage := user.NewProc("LoadImageW")
	sendMsg := user.NewProc("SendMessageW")
	hSmall, _, _ := loadImage.Call(0, uintptr(unsafe.Pointer(ip)), 1, 16, 16, 0x0010)
	if hSmall != 0 {
		sendMsg.Call(hwnd, 0x0080, 0, hSmall)
	}
	hBig, _, _ := loadImage.Call(0, uintptr(unsafe.Pointer(ip)), 1, 32, 32, 0x0010)
	if hBig != 0 {
		sendMsg.Call(hwnd, 0x0080, 1, hBig)
	}
}

func runWizard(p installPaths, wv2Version string) error {
	runtime.LockOSThread()
	htmlBytes, err := payload.ReadFile("setup.html")
	if err != nil {
		return err
	}
	token := randomToken()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ln.Close()

	var view webview2.WebView
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" || r.URL.Query().Get("key") != token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(strings.ReplaceAll(string(htmlBytes), "__TOKEN__", token)))
	})
	mux.HandleFunc("/api/preflight", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Setup-Token") != token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		blocked := ""
		if s, e := os.Stat(p.dir); e == nil && s.IsDir() && !isOwned(p) {
			blocked = fmt.Sprintf("目标目录已存在且非有效的 BenchRelay Link 安装目录: %s", p.dir)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"installDir":    p.dir,
			"webview2":      wv2Version,
			"nodeVersion":   findNodeVersion(),
			"upgrade":       isOwned(p),
			"blockedReason": blocked,
		})
	})
	mux.HandleFunc("/api/install", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("X-Setup-Token") != token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var req struct {
			StartMenu bool `json:"startMenu"`
			Desktop   bool `json:"desktop"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if err := performInstall(p, req.StartMenu, req.Desktop); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "executable": p.executable})
	})
	mux.HandleFunc("/api/launch", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("X-Setup-Token") != token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		cmd := exec.Command(p.executable)
		cmd.Dir = p.dir
		if err := cmd.Start(); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		if view != nil {
			view.Dispatch(func() { view.Terminate() })
		}
	})
	mux.HandleFunc("/api/close", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Setup-Token") != token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		if view != nil {
			view.Dispatch(func() { view.Terminate() })
		}
	})

	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	winW, winH := scaleWindowSize(600, 580)
	minW, minH := scaleWindowSize(540, 520)
	dataPath := filepath.Join(os.Getenv("LOCALAPPDATA"), "BenchRelayClean", "SetupWebView")
	view = webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  dataPath,
		WindowOptions: webview2.WindowOptions{
			Title:  "BenchRelay Link 安装向导",
			Width:  winW,
			Height: winH,
			IconId: 1,
			Center: true,
		},
	})
	if view == nil {
		return fmt.Errorf("无法创建图形安装窗口，请改用 --silent 参数静默安装。")
	}
	defer view.Destroy()
	if icoData, err := payload.ReadFile("benchrelay.ico"); err == nil {
		setSetupIcon(uintptr(view.Window()), icoData)
	}
	view.SetSize(int(minW), int(minH), webview2.HintMin)
	view.Navigate("http://" + ln.Addr().String() + "/?key=" + token)
	view.Run()
	return nil
}

func run() error {
	p, err := resolvePaths()
	if err != nil {
		return err
	}
	if hasArg("--uninstall") {
		return performUninstall(p)
	}
	version, ve := webviewloader.GetInstalledVersion()
	if ve != nil || version == "" {
		return fmt.Errorf("需要 Microsoft Edge WebView2 Runtime。\n请先从 https://developer.microsoft.com/microsoft-edge/webview2/ 下载安装后重新运行本安装程序。")
	}
	if quiet() {
		return performInstall(p, true, false)
	}
	return runWizard(p, version)
}

func main() {
	enableDPIAwareness()
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if !quiet() {
			dialog(err.Error(), "BenchRelay Link 安装向导", 0x10)
		}
		os.Exit(1)
	}
}
