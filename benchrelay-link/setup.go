package main

import (
 "embed"
 "fmt"
 "io"
 "os"
 "os/exec"
 "path/filepath"
 "strings"
 "syscall"
 "unsafe"
 "github.com/jchv/go-webview2/webviewloader"
)
//go:embed BenchRelay-Link.exe benchrelay.ico third-party-licenses.txt
var payload embed.FS
const product="BenchRelayLinkClean"
func quiet() bool {for _,a:=range os.Args[1:]{if a=="--silent"{return true}};return false}
func hasArg(v string)bool{for _,a:=range os.Args[1:]{if a==v{return true}};return false}
func dialog(text,title string,flags uintptr)uintptr{
 p,_:=syscall.UTF16PtrFromString(text);t,_:=syscall.UTF16PtrFromString(title)
 r,_,_:=syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0,uintptr(unsafe.Pointer(p)),uintptr(unsafe.Pointer(t)),flags)
 return r
}
func command(name string,args ...string)error{
 c:=exec.Command(name,args...);c.SysProcAttr=&syscall.SysProcAttr{HideWindow:true}
 out,e:=c.CombinedOutput();if e!=nil{return fmt.Errorf("%s: %v: %s",name,e,strings.TrimSpace(string(out)))};return nil
}
func atomicWrite(dest string,data []byte)error{
 tmp:=dest+".new";if e:=os.WriteFile(tmp,data,0600);e!=nil{return e}
 if e:=os.Rename(tmp,dest);e!=nil{os.Remove(tmp);return e};return nil
}
func copyFile(src,dst string)error{
 input,e:=os.Open(src);if e!=nil{return e};defer input.Close()
 temp:=dst+".new";output,e:=os.Create(temp);if e!=nil{return e}
 _,e=io.Copy(output,input);if e==nil{e=output.Sync()};if z:=output.Close();e==nil{e=z}
 if e!=nil{os.Remove(temp);return e};if e=os.Rename(temp,dst);e!=nil{os.Remove(temp)};return e
}
func exists(p string)bool{s,e:=os.Stat(p);return e==nil&&!s.IsDir()}
func main(){if err:=run();err!=nil{fmt.Fprintln(os.Stderr,err);if !quiet(){dialog(err.Error(),"BenchRelay Link Setup",0x10)};os.Exit(1)}}
func run()error{
 local,roaming:=os.Getenv("LOCALAPPDATA"),os.Getenv("APPDATA")
 if local==""||roaming==""{return fmt.Errorf("Windows user profile is unavailable")}
 dir:=filepath.Join(local,"Programs",product)
 executable:=filepath.Join(dir,"BenchRelay-Link.exe")
 icon:=filepath.Join(dir,"benchrelay.ico")
 licenses:=filepath.Join(dir,"third-party-licenses.txt")
 marker:=filepath.Join(dir,".benchrelay-owned")
 cacheDir:=filepath.Join(local,"BenchRelayClean","Installer")
 uninstaller:=filepath.Join(cacheDir,"Uninstall.exe")
 shortcut:=filepath.Join(roaming,"Microsoft","Windows","Start Menu","Programs","BenchRelay Link Clean.lnk")
 key:="HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\BenchRelayLinkClean"
 if os.Getenv("BENCHRELAY_INSTALL_TEST")=="1"{
  key+="Test"
  suffix:=os.Getenv("BENCHRELAY_TEST_SUFFIX")
  if len(suffix)>24{return fmt.Errorf("Invalid test suffix")}
  for _,ch:=range suffix{if !(ch>='a'&&ch<='z'||ch>='A'&&ch<='Z'||ch>='0'&&ch<='9'){return fmt.Errorf("Invalid test suffix")}}
  key+=suffix
 }
 owned:=func()bool{b,e:=os.ReadFile(marker);return e==nil&&string(b)=="BenchRelayLinkClean-v1"}
 if hasArg("--uninstall"){
  if !owned(){return fmt.Errorf("Installation ownership could not be verified. Nothing was removed.")}
  if !quiet()&&dialog("Remove the BenchRelay Link application and Start menu registration? Settings and the cached uninstaller will remain.","Uninstall BenchRelay Link",0x24)!=6{return nil}
  for _,p:=range []string{executable,icon,licenses,shortcut,marker}{if e:=os.Remove(p);e!=nil&&!os.IsNotExist(e){return e}}
  if e:=command("reg.exe","delete",key,"/f");e!=nil{return e}
  os.Remove(dir)
  if !quiet(){dialog("BenchRelay Link was uninstalled. Settings and the cached uninstaller remain.","Uninstall complete",0x40)}
  return nil
 }
 version,ve:=webviewloader.GetInstalledVersion()
 if ve!=nil||version==""{return fmt.Errorf("Microsoft Edge WebView2 Runtime is required. Install it from https://developer.microsoft.com/microsoft-edge/webview2/ then rerun this installer.")}
 if s,e:=os.Stat(dir);e==nil&&s.IsDir()&&!owned(){return fmt.Errorf("The destination already exists and is not a verified BenchRelay Link installation: %s",dir)}
 text:="Install BenchRelay Link for this Windows user?\n\nWebView2 Runtime detected. Node.js 20+, MobaXterm and hub4com are separate prerequisites. The application will look for existing installations and show setup guidance when needed. Existing serial sessions will not be closed."
 if !quiet()&&dialog(text,"Install BenchRelay Link",0x24)!=6{return nil}
 if e:=os.MkdirAll(dir,0700);e!=nil{return e}
 if e:=os.MkdirAll(cacheDir,0700);e!=nil{return e}
 for _,item:=range []struct{name,dest string}{{"BenchRelay-Link.exe",executable},{"benchrelay.ico",icon},{"third-party-licenses.txt",licenses}}{
  data,e:=payload.ReadFile(item.name);if e!=nil{return e}
  if e=atomicWrite(item.dest,data);e!=nil{return fmt.Errorf("Cannot install %s; close any running copy and retry: %v",item.name,e)}
 }
 if e:=atomicWrite(marker,[]byte("BenchRelayLinkClean-v1"));e!=nil{return e}
 self,e:=os.Executable();if e!=nil{return e}
 if !strings.EqualFold(self,uninstaller){if e=copyFile(self,uninstaller);e!=nil{return e}}
 if e=os.MkdirAll(filepath.Dir(shortcut),0700);e!=nil{return e}
 script:="$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:BR_SHORTCUT);$s.TargetPath=$env:BR_TARGET;$s.WorkingDirectory=[IO.Path]::GetDirectoryName($env:BR_TARGET);$s.IconLocation=$env:BR_ICON;$s.Save()"
 cmd:=exec.Command("powershell.exe","-NoProfile","-NonInteractive","-Command",script)
 cmd.SysProcAttr=&syscall.SysProcAttr{HideWindow:true}
 cmd.Env=append(os.Environ(),"BR_SHORTCUT="+shortcut,"BR_TARGET="+executable,"BR_ICON="+icon)
 if out,e:=cmd.CombinedOutput();e!=nil{return fmt.Errorf("Cannot create shortcut: %v %s",e,string(out))}
 values:=[][2]string{{"DisplayName","BenchRelay Link Clean"},{"DisplayVersion","0.1-candidate"},{"Publisher","BenchRelay"},{"InstallLocation",dir},{"DisplayIcon",icon},{"UninstallString",string(rune(34))+uninstaller+string(rune(34))+" --uninstall"}}
 for _,v:=range values{if e=command("reg.exe","add",key,"/v",v[0],"/t","REG_SZ","/d",v[1],"/f");e!=nil{return e}}
 if !quiet(){dialog("Installation complete. Open BenchRelay Link Clean from the Start menu. If dependencies are missing, follow the setup guidance in the app.","BenchRelay Link Setup",0x40)}
 return nil
}

