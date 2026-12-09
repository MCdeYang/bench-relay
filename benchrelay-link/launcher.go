package main
import (
 "embed"
 "bufio"
 "time"
 "runtime"
 webview2 "github.com/jchv/go-webview2"
 "github.com/jchv/go-webview2/webviewloader"
 "crypto/sha256"
 "encoding/hex"
 "fmt"
 "os"
 "os/exec"
 "path/filepath"
 "strconv"
 "strings"
 "syscall"
 "unsafe"
)
//go:embed app.mjs session.mjs coordinator.mjs interface.html
var assets embed.FS
func message(text string){p,_:=syscall.UTF16PtrFromString(text);t,_:=syscall.UTF16PtrFromString("BenchRelay Link");syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0,uintptr(unsafe.Pointer(p)),uintptr(unsafe.Pointer(t)),0x10)}
func findNode() string {
 choices:=[]string{}
 if p,e:=exec.LookPath("node.exe");e==nil{choices=append(choices,p)}
 for _,dir:=range []string{os.Getenv("ProgramFiles"),os.Getenv("ProgramFiles(x86)")} {if dir!=""{choices=append(choices,filepath.Join(dir,"nodejs","node.exe"))}}
 for _,p:=range choices{
  c:=exec.Command(p,"--version");c.SysProcAttr=&syscall.SysProcAttr{HideWindow:true}
  out,e:=c.Output();if e!=nil{continue}
  version:=strings.TrimPrefix(strings.TrimSpace(string(out)),"v")
  major,_:=strconv.Atoi(strings.Split(version,".")[0]);if major>=20{return p}
 }
 return ""
}
func run() error {
 runtime.LockOSThread()
 version,err:=webviewloader.GetInstalledVersion()
 if err!=nil||version==""{return fmt.Errorf("Microsoft Edge WebView2 Runtime is required. Install it from https://developer.microsoft.com/microsoft-edge/webview2/ and retry.")}
 node:=findNode();if node==""{return fmt.Errorf("Node.js 20 or newer is required. Install it from https://nodejs.org/en/download and open BenchRelay Link again.")}
 local:=os.Getenv("LOCALAPPDATA");if local==""{return fmt.Errorf("LOCALAPPDATA is unavailable.")}
 names:=[]string{"app.mjs","session.mjs","coordinator.mjs","interface.html"}
 h:=sha256.New();for _,name:=range names{b,e:=assets.ReadFile(name);if e!=nil{return e};h.Write(b)}
 folder:=filepath.Join(local,"BenchRelayClean","runtime",hex.EncodeToString(h.Sum(nil))[:16])
 if e:=os.MkdirAll(folder,0700);e!=nil{return e}
 for _,name:=range names{
  b,e:=assets.ReadFile(name);if e!=nil{return e}
  dest:=filepath.Join(folder,name)
  if existing,e:=os.ReadFile(dest);e==nil&&string(existing)==string(b){continue}
  tmp:=dest+".new";if e=os.WriteFile(tmp,b,0600);e!=nil{return e}
  if e=os.Rename(tmp,dest);e!=nil{return e}
 }
 cmd:=exec.Command(node,filepath.Join(folder,"app.mjs"));cmd.Dir=folder
 cmd.Env=append(os.Environ(),"BENCHRELAY_TEST_URL=1")
 cmd.SysProcAttr=&syscall.SysProcAttr{HideWindow:true}
 out,e:=cmd.StdoutPipe();if e!=nil{return e}
 if e=cmd.Start();e!=nil{return e}
 defer func(){cmd.Process.Kill();cmd.Wait()}()
 ready:=make(chan string,1);go func(){scanner:=bufio.NewScanner(out);if scanner.Scan(){ready<-strings.TrimSpace(scanner.Text())}else{ready<-""}}()
 var url string;select{case url=<-ready:case <-time.After(15*time.Second):return fmt.Errorf("The application service did not start.")}
 if !strings.HasPrefix(url,"http://127.0.0.1:"){return fmt.Errorf("The application service returned an invalid address.")}
 view:=webview2.NewWithOptions(webview2.WebViewOptions{Debug:false,AutoFocus:true,DataPath:filepath.Join(local,"BenchRelayClean","WebView"),WindowOptions:webview2.WindowOptions{Title:"BenchRelay Link",Width:1000,Height:720,Center:true}})
 if view==nil{return fmt.Errorf("Unable to create the WebView2 application window.")}
 defer view.Destroy()
 ico:=filepath.Join(local,"Programs","BenchRelayLinkClean","benchrelay.ico")
 if ip,e:=syscall.UTF16PtrFromString(ico);e==nil{
  user:=syscall.NewLazyDLL("user32.dll");h,_,_:=user.NewProc("LoadImageW").Call(0,uintptr(unsafe.Pointer(ip)),1,0,0,0x0010|0x0040)
  if h!=0{hwnd:=uintptr(view.Window());send:=user.NewProc("SendMessageW");send.Call(hwnd,0x0080,0,h);send.Call(hwnd,0x0080,1,h)}
 }
 view.SetSize(740,560,webview2.HintMin);view.Navigate(url);view.Run()
 return nil
}
func main(){if e:=run();e!=nil{message(e.Error())}}

