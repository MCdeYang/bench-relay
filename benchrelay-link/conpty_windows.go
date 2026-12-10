//go:build windows

package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

const (
	conptyExtStartupInfoPresent       = 0x00080000
	conptyStartfUseStdHandles         = 0x00000100
	conptyProcThreadAttrPseudoConsole = 0x00020016
	conptyInfiniteWait                = 0xFFFFFFFF
)

type conptyStartupInfoExW struct {
	StartupInfo   syscall.StartupInfo
	AttributeList uintptr
}

func conptyPackCoord(cols, rows int) uintptr {
	if cols < 1 {
		cols = 80
	}
	if rows < 1 {
		rows = 24
	}
	return uintptr(uint32(uint16(cols)) | (uint32(uint16(rows)) << 16))
}

func conptyEscapeCmd(args []string) string {
	out := make([]string, len(args))
	for i, a := range args {
		out[i] = syscall.EscapeArg(a)
	}
	return strings.Join(out, " ")
}

func runConpty(args []string) (int, error) {
	if len(args) < 5 {
		return 2, fmt.Errorf("usage: --conpty <dataPort> <ctrlPort> <cols> <rows> <exe> [args...]")
	}
	dataPort := args[0]
	ctrlPort := args[1]
	cols, _ := strconv.Atoi(args[2])
	rows, _ := strconv.Atoi(args[3])
	cmdArgs := args[4:]

	k32 := syscall.NewLazyDLL("kernel32.dll")
	createPC := k32.NewProc("CreatePseudoConsole")
	resizePC := k32.NewProc("ResizePseudoConsole")
	closePC := k32.NewProc("ClosePseudoConsole")
	initAttr := k32.NewProc("InitializeProcThreadAttributeList")
	updAttr := k32.NewProc("UpdateProcThreadAttribute")
	delAttr := k32.NewProc("DeleteProcThreadAttributeList")
	createProc := k32.NewProc("CreateProcessW")

	inR, inW, err := os.Pipe()
	if err != nil {
		return 1, err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		inR.Close()
		inW.Close()
		return 1, err
	}

	var hPC uintptr
	hr, _, _ := createPC.Call(conptyPackCoord(cols, rows), inR.Fd(), outW.Fd(), 0, uintptr(unsafe.Pointer(&hPC)))
	_ = inR.Close()
	_ = outW.Close()
	if hr != 0 || hPC == 0 {
		_ = inW.Close()
		_ = outR.Close()
		return 1, fmt.Errorf("CreatePseudoConsole failed: 0x%x", hr)
	}

	var attrSize uintptr
	initAttr.Call(0, 1, 0, uintptr(unsafe.Pointer(&attrSize)))
	attrBuf := make([]byte, attrSize)
	r1, _, e1 := initAttr.Call(uintptr(unsafe.Pointer(&attrBuf[0])), 1, 0, uintptr(unsafe.Pointer(&attrSize)))
	if r1 == 0 {
		closePC.Call(hPC)
		_ = inW.Close()
		_ = outR.Close()
		return 1, e1
	}
	defer delAttr.Call(uintptr(unsafe.Pointer(&attrBuf[0])))

	r2, _, e2 := updAttr.Call(uintptr(unsafe.Pointer(&attrBuf[0])), 0, conptyProcThreadAttrPseudoConsole, hPC, unsafe.Sizeof(hPC), 0, 0)
	if r2 == 0 {
		closePC.Call(hPC)
		_ = inW.Close()
		_ = outR.Close()
		return 1, e2
	}

	var si conptyStartupInfoExW
	si.StartupInfo.Cb = uint32(unsafe.Sizeof(si))
	si.StartupInfo.Flags = conptyStartfUseStdHandles
	si.AttributeList = uintptr(unsafe.Pointer(&attrBuf[0]))
	var pi syscall.ProcessInformation

	cmdLine := utf16.Encode([]rune(conptyEscapeCmd(cmdArgs) + "\x00"))
	r3, _, e3 := createProc.Call(
		0,
		uintptr(unsafe.Pointer(&cmdLine[0])),
		0, 0, 0,
		conptyExtStartupInfoPresent,
		0, 0,
		uintptr(unsafe.Pointer(&si)),
		uintptr(unsafe.Pointer(&pi)),
	)
	if r3 == 0 {
		closePC.Call(hPC)
		_ = inW.Close()
		_ = outR.Close()
		return 1, e3
	}
	_ = syscall.CloseHandle(pi.Thread)

	conn, err := net.Dial("tcp", "127.0.0.1:"+dataPort)
	if err != nil {
		_ = syscall.TerminateProcess(pi.Process, 1)
		_ = syscall.CloseHandle(pi.Process)
		closePC.Call(hPC)
		_ = inW.Close()
		_ = outR.Close()
		return 1, err
	}

	if ctrlPort != "" && ctrlPort != "0" {
		if cc, cerr := net.Dial("tcp", "127.0.0.1:"+ctrlPort); cerr == nil {
			go func() {
				defer cc.Close()
				sc := bufio.NewScanner(cc)
				for sc.Scan() {
					parts := strings.Split(strings.TrimSpace(sc.Text()), ",")
					if len(parts) == 2 {
						c, ce := strconv.Atoi(parts[0])
						r, re := strconv.Atoi(parts[1])
						if ce == nil && re == nil && c > 0 && r > 0 {
							resizePC.Call(hPC, conptyPackCoord(c, r))
						}
					}
				}
			}()
		}
	}

	doneOut := make(chan struct{})
	go func() {
		_, _ = io.Copy(conn, outR)
		close(doneOut)
	}()
	go func() {
		_, _ = io.Copy(inW, conn)
		_ = inW.Close()
	}()

	_, _ = syscall.WaitForSingleObject(pi.Process, conptyInfiniteWait)
	var code uint32
	_ = syscall.GetExitCodeProcess(pi.Process, &code)
	_ = syscall.CloseHandle(pi.Process)
	closePC.Call(hPC)
	<-doneOut
	_ = conn.Close()
	_ = outR.Close()
	return int(code), nil
}
