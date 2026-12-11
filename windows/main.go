// PiHub-Setup.exe: writes the embedded PowerShell installer to a temp file and runs it.
package main

import (
	_ "embed"
	"os"
	"os/exec"
	"path/filepath"
)

//go:embed install.ps1
var script []byte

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
	cmd := exec.Command("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", p)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	_ = cmd.Run()
}
