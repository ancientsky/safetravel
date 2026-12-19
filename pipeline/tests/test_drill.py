"""tests/drill/drill.py (#60): never against the public site; only localhost or a named, approved test host."""
import importlib.util

import pytest

from .conftest import REPO


def _drill():
    spec = importlib.util.spec_from_file_location("drill", REPO / "tests" / "drill" / "drill.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


@pytest.mark.parametrize("url", ["https://ancientsky.github.io/safetravel/", "https://x.github.io/", "http://GITHUB.IO/a",
                                 "https://raw.githubusercontent.com/x"])
def test_refuses_the_public_site(url):
    with pytest.raises(SystemExit, match="refusing"):
        _drill().check_target(url, ["ancientsky.github.io"])   # even when someone "allows" it


def test_other_hosts_need_approval():
    d = _drill()
    with pytest.raises(SystemExit, match="not an approved test host"):
        d.check_target("https://mirror.example.internal/safetravel/", [])
    assert d.check_target("https://mirror.example.internal/safetravel", ["mirror.example.internal"]).endswith("/safetravel/")
    assert d.check_target("http://127.0.0.1:8094/", []) == "http://127.0.0.1:8094/"


def test_cli_refuses_before_any_request(capsys):
    with pytest.raises(SystemExit, match="refusing"):
        _drill().main(["--target", "https://ancientsky.github.io/safetravel/"])


def test_local_nginx_config_is_the_mirror_config_without_tls(tmp_path):
    d = _drill()
    conf = d.nginx_conf((REPO / "scripts/mirror/nginx-safetravel.conf").read_text(encoding="utf-8"), 8099, tmp_path / "www",
                        tmp_path / "state", tmp_path / "logs")
    assert "listen 127.0.0.1:8099;" in conf and "ssl_certificate" not in conf and "return 301 https://" not in conf
    assert "map $uri $safetravel_cache_control" in conf and "add_header Cache-Control $safetravel_cache_control always;" in conf
