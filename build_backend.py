"""Small deterministic PEP 517 build backend using only the Python stdlib."""
import base64
import csv
import gzip
import hashlib
import io
from pathlib import Path
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parent
NAME = "open_vgpu"
VERSION = "0.5.0"
DIST = f"{NAME}-{VERSION}.dist-info"


def _load_scripts(pyproject_path: Path) -> dict[str, str]:
    try:
        import tomllib  # Python 3.11+
        return tomllib.loads(pyproject_path.read_text(encoding="utf-8"))["project"]["scripts"]
    except ModuleNotFoundError:
        scripts: dict[str, str] = {}
        in_scripts = False
        for raw in pyproject_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("[") and line.endswith("]"):
                in_scripts = line == "[project.scripts]"
                continue
            if in_scripts and "=" in line:
                k, v = line.split("=", 1)
                scripts[k.strip()] = v.strip().strip('"').strip("'")
        return scripts


def _pypi_readme(root: Path) -> str:
    readme_path = root / "README.md"
    if not readme_path.is_file():
        return ""
    raw = readme_path.read_text(encoding="utf-8")
    asset_base = "https://raw.githubusercontent.com/nodus-compute/open-vgpu/main/docs/assets/"
    return raw.replace('="docs/assets/', f'="{asset_base}').replace("(docs/assets/", f"({asset_base}")


SCRIPTS = _load_scripts(ROOT / "pyproject.toml")
METADATA = f"""Metadata-Version: 2.1
Name: open-vgpu
Version: {VERSION}
Summary: Sub-GPU virtualization and fractional memory scheduling for AI workloads on Kubernetes, Docker, and bare-metal Linux
Home-page: https://vgpu.nodus-compute.ai
Author: Nodus Compute
License: Apache-2.0
Project-URL: Homepage, https://vgpu.nodus-compute.ai
Project-URL: Repository, https://github.com/nodus-compute/open-vgpu
Project-URL: Documentation, https://github.com/nodus-compute/open-vgpu#readme
Project-URL: Research, https://research.nodus-compute.ai
Project-URL: Issues, https://github.com/nodus-compute/open-vgpu/issues
Keywords: gpu,vgpu,cuda,nvidia,kubernetes,fractional-gpu,pytorch,vllm,hami,mps
Classifier: Development Status :: 4 - Beta
Classifier: Intended Audience :: Developers
Classifier: Intended Audience :: System Administrators
Classifier: Intended Audience :: Science/Research
Classifier: License :: OSI Approved :: Apache Software License
Classifier: Operating System :: POSIX :: Linux
Classifier: Programming Language :: C
Classifier: Programming Language :: Python :: 3
Classifier: Programming Language :: Python :: 3.10
Classifier: Programming Language :: Python :: 3.11
Classifier: Programming Language :: Python :: 3.12
Classifier: Programming Language :: Python :: 3.13
Classifier: Topic :: Scientific/Engineering :: Artificial Intelligence
Classifier: Topic :: System :: Distributed Computing
Requires-Python: >=3.10
Description-Content-Type: text/markdown

{_pypi_readme(ROOT)}
"""


def build_wheel(wheel_directory, config_settings=None, metadata_directory=None):
    files = {str(p.relative_to(ROOT / "src")): p.read_bytes()
             for p in sorted((ROOT / "src").rglob("*.py"))}
    # Bundle zero-header C11 shim source so `pip install open-vgpu` / `uv tool install open-vgpu`
    # compiles libopenvgpu.so on demand without requiring `install.sh` or CUDA SDK headers.
    for shim_name in ("openvgpu.c", "build.sh"):
        shim_file = ROOT / "shim" / shim_name
        if shim_file.is_file():
            files[f"open_vgpu/_shim/{shim_name}"] = shim_file.read_bytes()
    files.update({f"{DIST}/METADATA": METADATA.encode("utf-8"),
                  f"{DIST}/WHEEL": b"Wheel-Version: 1.0\nGenerator: nodus-stdlib-build\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
                  f"{DIST}/entry_points.txt": b"[console_scripts]\n" + b"".join(
                      f"{c} = {t}\n".encode() for c, t in SCRIPTS.items()),
                  f"{DIST}/LICENSE": (ROOT / "LICENSE").read_bytes(),
                  f"{DIST}/PROVENANCE.json": (ROOT / "PROVENANCE.json").read_bytes()})
    record = io.StringIO(newline="")
    writer = csv.writer(record, lineterminator="\n")
    for path, content in sorted(files.items()):
        digest = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode()
        writer.writerow((path, "sha256=" + digest, len(content)))
    writer.writerow((f"{DIST}/RECORD", "", ""))
    files[f"{DIST}/RECORD"] = record.getvalue().encode()
    filename = f"{NAME}-{VERSION}-py3-none-any.whl"
    target = Path(wheel_directory)
    target.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target / filename, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for path, content in sorted(files.items()):
            info = zipfile.ZipInfo(path, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, content)
    return filename


def build_editable(wheel_directory, config_settings=None, metadata_directory=None):
    files = {
        f"{NAME}.pth": f"{ROOT / 'src'}\n".encode("utf-8"),
        f"{DIST}/METADATA": METADATA.encode("utf-8"),
        f"{DIST}/WHEEL": b"Wheel-Version: 1.0\nGenerator: nodus-stdlib-build\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
        f"{DIST}/entry_points.txt": b"[console_scripts]\n" + b"".join(
            f"{c} = {t}\n".encode() for c, t in SCRIPTS.items()),
        f"{DIST}/LICENSE": (ROOT / "LICENSE").read_bytes(),
        f"{DIST}/PROVENANCE.json": (ROOT / "PROVENANCE.json").read_bytes(),
    }
    record = io.StringIO(newline="")
    writer = csv.writer(record, lineterminator="\n")
    for path, content in sorted(files.items()):
        digest = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode()
        writer.writerow((path, "sha256=" + digest, len(content)))
    writer.writerow((f"{DIST}/RECORD", "", ""))
    files[f"{DIST}/RECORD"] = record.getvalue().encode()
    filename = f"{NAME}-{VERSION}-0.editable-py3-none-any.whl"
    target = Path(wheel_directory)
    target.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target / filename, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for path, content in sorted(files.items()):
            info = zipfile.ZipInfo(path, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, content)
    return filename


def build_sdist(sdist_directory, config_settings=None):
    filename = f"{NAME}-{VERSION}.tar.gz"
    target = Path(sdist_directory)
    target.mkdir(parents=True, exist_ok=True)
    paths = [ROOT / n for n in ("pyproject.toml", "build_backend.py", "LICENSE", "README.md", "PROVENANCE.json")]
    paths += [p for folder in ("src", "shim", "tools", "docs", "examples", "tests", "kubernetes")
              if (ROOT / folder).exists()
              for p in sorted((ROOT / folder).rglob("*"))
              if p.is_file() and "__pycache__" not in p.parts and not p.name.endswith(".pyc") and p.suffix != ".so"]
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        pkg_info_bytes = METADATA.encode("utf-8")
        pkg_info = tarfile.TarInfo(f"{NAME}-{VERSION}/PKG-INFO")
        pkg_info.size, pkg_info.mtime, pkg_info.mode = len(pkg_info_bytes), 1767225600, 0o644
        pkg_info.uid = pkg_info.gid = 0
        pkg_info.uname = pkg_info.gname = ""
        tar.addfile(pkg_info, io.BytesIO(pkg_info_bytes))
        for path in sorted(paths):
            data = path.read_bytes()
            info = tarfile.TarInfo(f"{NAME}-{VERSION}/{path.relative_to(ROOT)}")
            info.size, info.mtime, info.mode = len(data), 1767225600, 0o755 if path.suffix == ".sh" or path.parent.name == "tools" else 0o644
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            tar.addfile(info, io.BytesIO(data))
    with open(target / filename, "wb") as out:
        with gzip.GzipFile(filename="", mode="wb", fileobj=out, compresslevel=9, mtime=1767225600) as gz:
            gz.write(raw.getvalue())
    return filename
