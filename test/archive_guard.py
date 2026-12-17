import io, hashlib, json, stat, tarfile, zipfile
from pathlib import PurePosixPath
FORBIDDEN = {"node_modules", ".git", ".DS_Store", ".whale-haven", "whale-private", "pre-upgrade-private", ".vscode-test"}
PRIVATE_DIRECTORIES = {"profiles", "credentials", "private-credentials", ".dsh", ".deepseek-harness", ".ssh", ".aws"}
ASSET_ROOT = "extensions/dsh-whale-haven/assets/characters/dafeiyu/"
CHARACTER_ACTIONS = {"idle.png": "still", "idle.webp": "idle", "run.webp": "run", "actions-v1.webp": "actions"}
ASSETS = {ASSET_ROOT + name for name in CHARACTER_ACTIONS}
def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_path(name):
    require(isinstance(name, str) and name and "\\" not in name, f"Invalid archive path: {name}")
    path = PurePosixPath(name)
    require(not path.is_absolute() and ".." not in path.parts, f"Unsafe archive path: {name}")
    require(not any(part in FORBIDDEN or part == ".env" or part.startswith(".env.") for part in path.parts), f"Forbidden private/dependency path: {name}")
    require(not any(part in PRIVATE_DIRECTORIES for part in path.parts[:-1]), f"Private data directory: {name}")
    return path


def inspect_package(path, record):
    data = path.read_bytes()
    require(digest(data) == record["sha256"] and len(data) == record["bytes"], f"Package differs from current source record: {path.name}")
    if path.suffix == ".tgz":
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
            require(len(archive.getnames()) == len(set(archive.getnames())), f"Duplicate tar members: {path.name}")
            for item in archive.getmembers():
                safe_path(item.name)
                require(item.isfile() or item.isdir(), f"Unexpected tar member type: {item.name}")
                require(item.name == "package" or item.name.startswith("package/"), f"Unexpected tar root: {item.name}")
            package = json.load(archive.extractfile("package/package.json"))
            info = json.load(archive.extractfile("package/lib/build-info.json")) if package["name"] == "dsh-whale-haven" else None
            if info is not None:
                if record.get("localOnly"):
                    require(set(info.get("characterHashes", {})) == set(CHARACTER_ACTIONS.values()), "Local Whale package must register every whitelisted character resource")
                else:
                    require(not info.get("characterHashes"), "Public Whale package must not register local character art")
                    require(not any(PurePosixPath(name).name in CHARACTER_ACTIONS for name in archive.getnames()), "Public Whale package contains a local character source image")
                    for action in CHARACTER_ACTIONS.values():
                        chunk = archive.extractfile(f"package/lib/client.character-{action}.js")
                        require(chunk is not None and b"data:image/" not in chunk.read(), f"Public Whale package contains local character art: {action}")
    else:
        require(path.suffix == ".vsix", f"Unexpected installable package: {path.name}")
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            require(archive.testzip() is None, f"Invalid VSIX: {path.name}")
            require(len(archive.namelist()) == len(set(archive.namelist())), f"Duplicate VSIX members: {path.name}")
            for item in archive.infolist():
                safe_path(item.filename)
                require(not stat.S_ISLNK(item.external_attr >> 16), f"VSIX symlink: {item.filename}")
            package = json.loads(archive.read("extension/package.json"))
            info = None
    require(package["version"] == record["version"], f"Package version differs from source record: {path.name}")
    result = {"file": record["destination"], "name": package["name"], "version": package["version"], "sha256": digest(data), "bytes": len(data)}
    if info is not None:
        require(info["version"] == record["version"] and info["localCharacterAssets"] is bool(record.get("localOnly")), f"Whale build metadata differs: {path.name}")
        require(info["redistribution"] == ("local-user-preview-only" if record.get("localOnly") else "source-and-code-only"), f"Whale distribution mode differs: {path.name}")
        result["buildInfo"] = info
    return result


