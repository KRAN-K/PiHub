// PiHub-Setup.exe: writes the embedded files (the PowerShell installer, plus the
// Chrome extension's signed package) to a temp folder and runs the installer.
package main

import (
	_ "embed"
	"os"
	"os/exec"
	"path/filepath"
)

//go:embed install.ps1
var script []byte

//go:embed extension.crx
var extensionCRX []byte

//go:embed update.xml
var updateXML []byte

func main() {
	dir, err := os.MkdirTemp("", "pihub")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(dir)
	p := filepath.Join(dir, "install.ps1")
	if err := os.WriteFile(p, script, 0o600); err != nil {
		panic(err)
	}
	// Written alongside install.ps1 so the script can find them via $PSScriptRoot,
	// both on this first (possibly non-admin) run and after it re-launches itself elevated.
	if err := os.WriteFile(filepath.Join(dir, "extension.crx"), extensionCRX, 0o600); err != nil {
		panic(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "update.xml"), updateXML, 0o600); err != nil {
		panic(err)
	}
	cmd := exec.Command("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", p)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	_ = cmd.Run()
}
