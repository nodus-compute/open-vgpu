package plugin

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// StageLibraries atomically copies all shared libraries and recreates SONAME
// symlinks from srcDir (e.g. /usr/share/open-vgpu/lib) into dstDir
// (e.g. /opt/open-vgpu/lib) so distroless DaemonSet initContainers can install
// the interposer and runtime libraries onto Kubernetes GPU nodes without a shell.
func StageLibraries(srcDir, dstDir string) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return fmt.Errorf("mkdir %s: %w", dstDir, err)
	}
	entries, err := os.ReadDir(srcDir)
	if err != nil {
		return fmt.Errorf("readdir %s: %w", srcDir, err)
	}
	for _, e := range entries {
		srcPath := filepath.Join(srcDir, e.Name())
		dstPath := filepath.Join(dstDir, e.Name())
		info, err := os.Lstat(srcPath)
		if err != nil {
			return fmt.Errorf("lstat %s: %w", srcPath, err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			target, err := os.Readlink(srcPath)
			if err != nil {
				return fmt.Errorf("readlink %s: %w", srcPath, err)
			}
			tmpLink := dstPath + ".tmp"
			_ = os.Remove(tmpLink)
			if err := os.Symlink(target, tmpLink); err != nil {
				return fmt.Errorf("symlink %s -> %s: %w", tmpLink, target, err)
			}
			if err := os.Rename(tmpLink, dstPath); err != nil {
				_ = os.Remove(tmpLink)
				return fmt.Errorf("rename symlink %s: %w", dstPath, err)
			}
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if err := copyFileAtomic(srcPath, dstPath, 0o755); err != nil {
			return err
		}
	}
	return nil
}

func copyFileAtomic(srcPath, dstPath string, perm os.FileMode) error {
	in, err := os.Open(srcPath)
	if err != nil {
		return fmt.Errorf("open %s: %w", srcPath, err)
	}
	defer in.Close()

	tmpPath := dstPath + ".tmp"
	out, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return fmt.Errorf("create %s: %w", tmpPath, err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("copy %s -> %s: %w", srcPath, tmpPath, err)
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("sync %s: %w", tmpPath, err)
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close %s: %w", tmpPath, err)
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename %s -> %s: %w", tmpPath, dstPath, err)
	}
	return nil
}
