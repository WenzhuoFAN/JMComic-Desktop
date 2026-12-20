"""One download per process. Only UTF-8 JSON lines are written to stdout."""
import errno
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import redirect_stdout
from copy import copy
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile

import jmcomic as jm
from curl_cffi.requests.exceptions import RequestException
from PIL import Image

TIMEOUT = 20
SUFFIXES = {".jpg", ".jpeg", ".webp", ".png", ".gif"}


class TaskError(Exception):
    """A short message safe for display in the desktop UI."""


def parse_task(raw):
    try:
        task = json.loads(raw)
        if (isinstance(task, dict)
                and isinstance(task["id"], str)
                and re.fullmatch(r"[1-9][0-9]{0,15}", task["id"])
                and task["kind"] in ("album", "photo")
                and task["format"] in ("original", "jpg", "png", "webp")
                and task["client"] in ("api", "html")
                and type(task["threads"]) is int and 1 <= task["threads"] <= 16
                and isinstance(task["directory"], str) and "\0" not in task["directory"]
                and Path(task["directory"]).is_absolute()):
            return task
    except (ValueError, KeyError):
        pass
    raise TaskError("任务参数无效，请检查编号和下载设置。")


class DomainLookup:
    """Bound the HTML client's otherwise unbounded manual redirect loop."""

    def __init__(self):
        self.transport = jm.JmModuleConfig.new_postman(timeout=TIMEOUT)
        self.visited = set()

    def get(self, url, **kwargs):
        if url in self.visited or len(self.visited) >= 5:
            raise TaskError("网页接口重定向次数过多，请稍后再试。")
        self.visited.add(url)
        return self.transport.get(url, **kwargs)


def create_client(kind):
    domains = []
    if kind == "html" and not jm.JmModuleConfig.DOMAIN_HTML_LIST:
        domains = [jm.JmModuleConfig.get_html_domain(DomainLookup())]
    option = jm.JmOption.construct({
        "log": False,
        "client": {
            "impl": kind,
            "domain": domains,
            "retry_times": 2,
            "postman": {"meta_data": {"timeout": TIMEOUT}},
        },
    })
    return option.build_jm_client()


def ensure_directory(directory):
    directory.mkdir(parents=True, exist_ok=True)
    if directory.is_symlink() or (hasattr(directory, "is_junction") and directory.is_junction()):
        raise TaskError("任务目录中有链接，请选择其他保存位置。")


def valid_image(path, formats=("JPEG", "PNG", "WEBP", "GIF")):
    try:
        with Image.open(path, formats=formats) as image:
            image.load()  # Header checks alone can miss interrupted files.
        return True
    except (OSError, ValueError, SyntaxError):
        return False


def cached_cover(target):
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise TaskError("封面路径不可用，请检查下载目录。")
    return target.is_file() and valid_image(target, ("JPEG",))


def save_cover(client, album_id, target):
    with NamedTemporaryFile(dir=target.parent, prefix=".jm-", suffix=".jpg", delete=False) as f:
        tmp = Path(f.name)
    try:
        client.download_album_cover(album_id, str(tmp), size="_3x4")
        if not valid_image(tmp, ("JPEG",)):
            raise TaskError("未收到有效的漫画封面。")
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)


def try_cover(client, album_id, target, send):
    # The optional cover must not hold up pages or change their retry policy.
    try:
        if not cached_cover(target):
            preview = copy(client)
            preview.postman = client.postman.copy()
            preview["timeout"] = 5
            preview.retry_times = 0
            save_cover(preview, album_id, target)
    except Exception:
        return  # The library falls back to the first page.
    send("cover")


def cover_only(task, send):
    target = Path(task["directory"]) / "cover.jpg"
    ensure_directory(target.parent)
    if not cached_cover(target):
        client = create_client(task["client"])
        album_id = task["id"]
        if task["kind"] == "photo":
            chapter = client.get_photo_detail(task["id"], fetch_album=False, fetch_scramble_id=False)
            album_id = chapter.album_id
        save_cover(client, album_id, target)
    send("cover")


def save_page(client, page, folder, output_format):
    # Never interpolate remote titles or file names into local paths.
    suffix = page.img_file_suffix.lower()
    if suffix not in SUFFIXES:
        raise TaskError("来源包含不支持的图片格式。")
    if output_format != "original" and not page.is_gif:
        suffix = "." + output_format
    target = folder / f"{page.index:05d}{suffix}"
    if target.is_symlink():
        raise TaskError("图片路径指向链接，已停止写入。")
    if target.is_file() and valid_image(target):
        return

    # Start writing only after the network request, so a paused transfer
    # doesn't leave empty files for every in-flight page.
    response = client.get_jm_image(page.download_url)
    response.require_success()
    # Keep the real suffix for jmcomic's format converter. Windows requires
    # closing the temporary handle before the downloader opens the same file.
    with NamedTemporaryFile(dir=folder, prefix=".jm-", suffix=suffix, delete=False) as f:
        tmp = Path(f.name)
    try:
        if suffix == ".jpg" and page.img_file_suffix.lower() not in (".jpg", ".jpeg"):
            # JPEG has no alpha channel. Composite transparent pages on white.
            with response.to_decoded_image(int(page.scramble_id), img_url=page.download_url) as image:
                if image.mode == "RGB":
                    image.save(tmp)
                else:
                    with image.convert("RGBA") as rgba, Image.new("RGB", image.size, "white") as out:
                        out.paste(rgba, mask=rgba)
                        out.save(tmp)
        else:
            response.transfer_to(str(tmp), int(page.scramble_id), img_url=page.download_url)
        if not valid_image(tmp):
            raise TaskError("收到的图片不完整，请稍后重试。")
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)


def download(task, send):
    root = Path(task["directory"])
    ensure_directory(root)
    client = create_client(task["client"])
    if task["kind"] == "album":
        detail = client.get_album_detail(task["id"])
        chapters = detail
        total = detail.page_count
    else:
        detail = client.get_photo_detail(task["id"])
        chapters = [detail]
        total = len(detail)
    send("meta", title=detail.name, author=detail.author, chapters=len(chapters))

    done = 0
    preview = ThreadPoolExecutor(max_workers=1)
    pool = ThreadPoolExecutor(max_workers=task["threads"])
    try:
        preview.submit(try_cover, client, detail.album_id, root / "cover.jpg", send)
        for index, chapter in enumerate(chapters, 1):
            client.check_photo(chapter)
            if not len(chapter):
                raise TaskError(f"第 {index} 章未返回任何图片，请稍后重试。")
            # Album counts can be stale. Use the actual page list as soon as
            # the last chapter is available, without prefetching a whole series.
            remaining = len(chapters) - index
            counted = done + len(chapter)
            total = max(total, counted + remaining) if remaining else counted
            name = chapter.name or f"第 {index} 章"
            send("progress", done=done, total=total, chapter=name)
            folder = root / f"{index:05d}"
            ensure_directory(folder)
            futures = [pool.submit(save_page, client, page, folder, task["format"])
                       for page in chapter]
            for future in as_completed(futures):
                future.result()  # A failed page must fail the whole task.
                done += 1
                send("progress", done=done, total=total, chapter=name)
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
        preview.shutdown(wait=True)
    if not done or done != total:
        raise TaskError("部分图片未下载，请重试以补齐缺失的页面。")
    send("done", done=done, total=total)


def error_message(error):
    if isinstance(error, TaskError):
        return str(error)
    if isinstance(error, jm.MissingAlbumPhotoException):
        return "找不到对应的作品或章节，请检查编号和下载类型。"
    if isinstance(error, jm.AuthExpiredException):
        return "该内容需要登录，当前仅支持公开访问的内容。"
    if isinstance(error, (jm.RequestRetryAllFailException, RequestException, TimeoutError)):
        return "无法连接到来源，请检查网络或切换下载接口后重试。"
    if isinstance(error, OSError) and error.errno == errno.ENOSPC:
        return "磁盘空间不足，请释放空间后重试。"
    if isinstance(error, OSError) and error.errno is not None:
        return "无法读写下载目录，请检查目录权限和文件路径。"
    if isinstance(error, ImportError):
        return "缺少下载组件，请重新安装应用。"
    # Upstream exception text can contain URLs, HTTP data and local paths.
    return "下载失败，请核对编号，稍后重试或切换下载接口。"


def self_test():
    # Include lazy native dependencies in both the bundle and the smoke test.
    import yaml
    from Crypto.Cipher import AES
    from PIL import features

    if not (yaml and AES and all(features.check(k) for k in ("jpg", "zlib", "webp"))):
        raise TaskError("下载组件自检失败。")


def main(args, stdin, stdout):
    def send(event, **fields):
        payload = json.dumps({"type": event, **fields}, ensure_ascii=False)
        stdout.write(payload.encode("utf-8", errors="replace") + b"\n")
        stdout.flush()

    with redirect_stdout(sys.stderr):
        jm.JmModuleConfig.disable_jm_log()
        try:
            if args == ["--self-test"]:
                self_test()
                send("ready", version=jm.__version__)
            elif args == ["--cover-only"]:
                cover_only(parse_task(stdin.readline()), send)
            else:
                download(parse_task(stdin.readline()), send)
        except Exception as exc:
            send("error", message=error_message(exc))
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:], sys.stdin.buffer, sys.stdout.buffer))
