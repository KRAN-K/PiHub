// PiHub-FixLogin.exe: writes the embedded PowerShell script to a temp folder and
// runs it. The script shows this PC's Windows sign-in username, can set a brand
// new known password (you're already an admin, so the old one isn't needed), and
// pushes the result onto this PC's own card in Pi Hub. It self-elevates, so this
// works whether launched as Administrator or not.
package main

import (
	_ "embed"
	"os"
	"os/exec"
	"path/filepath"
)

//go:embed fixlogin.ps1
var script []byte

func main() {
	dir, err := os.MkdirTemp("", "pihub-fixlogin")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(dir)
	p := filepath.Join(dir, "fixlogin.ps1")
	if err := os.WriteFile(p, script, 0o600); err != nil {
		panic(err)
	}
	cmd := exec.Command("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", p)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	_ = cmd.Run()
}
