"""تنظيف ريليزات الرندر الأقدم من N يومًا (افتراضي 30) — يحافظ على الريبو مرتبًا.

الاستدعاء من الوركفلو:
  python worker/cleanup_releases.py <days>

متطلبات البيئة: GITHUB_TOKEN + GITHUB_REPOSITORY (متوفرة داخل Actions).
يعمل best-effort: أي خطأ يُطبع ولا يفشل الوركفلو (continue-on-error).
"""

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Optional


def _api(path: str, token: str, method: str = "GET") -> Any:
    req = urllib.request.Request(
        f"https://api.github.com{path}",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "User-Agent": "omahmoud-pipeline",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = resp.read().decode()
            return json.loads(body) if body else None
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return None
        raise


def main() -> None:
    token = (os.environ.get("GITHUB_TOKEN") or "").strip()
    repo = (os.environ.get("GITHUB_REPOSITORY") or "").strip()
    if not token or not repo:
        print("[cleanup] GITHUB_TOKEN/GITHUB_REPOSITORY ناقصة — تخطي")
        return

    try:
        days = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    except ValueError:
        days = 30

    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    page = 1
    deleted = 0
    while True:
        releases = _api(f"/repos/{repo}/releases?per_page=100&page={page}", token)
        if not releases:
            break
        for rel in releases:
            tag = rel.get("tag_name") or ""
            created = rel.get("created_at") or ""
            if not tag.startswith("render-"):
                continue
            try:
                dt = datetime.fromisoformat(created.replace("Z", "+00:00"))
            except ValueError:
                continue
            if dt >= cutoff:
                continue
            # حذف الـassets أولًا ثم الريليز
            for asset in rel.get("assets", []):
                try:
                    _api(f"/repos/{repo}/releases/assets/{asset['id']}", token, "DELETE")
                except Exception as err:  # noqa: BLE001
                    print(f"[cleanup] asset {asset.get('name')}: {err}")
            try:
                _api(f"/repos/{repo}/releases/{rel['id']}", token, "DELETE")
                deleted += 1
                print(f"[cleanup] حُذف {tag} ({created[:10]})")
            except Exception as err:  # noqa: BLE001
                print(f"[cleanup] release {tag}: {err}")
        if len(releases) < 100:
            break
        page += 1

    print(f"[cleanup] انتهى — حُذف {deleted} ريليز أقدم من {days} يوم")


if __name__ == "__main__":
    main()
