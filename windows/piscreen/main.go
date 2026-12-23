// PiScreen.exe: writes the embedded PowerShell script to a temp folder and runs it
// with no visible console (it's a WinForms window now). Passes its own path so the
// script can install a permanent copy and Start Menu/Desktop shortcuts on first run.
package main

import (
	_ "embed"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

//go:embed piscreen.ps1
var script []byte

func main() {
	dir, err := os.MkdirTemp("", "piscreen")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(dir)
	p := filepath.Join(dir, "piscreen.ps1")
	if err := os.WriteFile(p, script, 0o600); err != nil {
		panic(err)
	}
	self, err := os.Executable()
	if err != nil {
		self = ""
	}
	args := []string{"-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", p}
	if self != "" {
		args = append(args, self)
	}
	cmd := exec.Command("powershell.exe", args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Run()
}
