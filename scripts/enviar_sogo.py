#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
enviar_sogo.py - Envia correo desde d.minguez@previjob.com usando el webmail SOGo por HTTPS
(el proxy de la caja bloquea SMTP/IMAP). Solo libreria estandar de Python.

Credenciales (NUNCA en el repo ni en la salida):
  PREVIJOB_WEBMAIL_USER      (opcional, por defecto d.minguez@previjob.com)
  PREVIJOB_WEBMAIL_PASSWORD  (obligatoria)
  o bien un fichero chmod 600 con lineas CLAVE=valor: ruta en PREVIJOB_WEBMAIL_ENV_FILE
  (por defecto /home/box/.config/previjob-webmail.env)

Uso:
  enviar_sogo.py --to a@x.com [--to b@x.com] [--cc d.minguez@previjob.com] \
      --subject "Asunto" --body cuerpo.txt|cuerpo.html [--adjunto a.pdf ...] \
      [--archivar-en "GRUPO HOUSFY"] [--dry-run]
  enviar_sogo.py --listar-carpetas
  enviar_sogo.py --listar-mensajes "Sent" [--max 10]
  enviar_sogo.py --descargar-adjuntos "Sent" UID --salida /tmp/dir      (verificar adjuntos)
  enviar_sogo.py --borrar-mensaje "GRUPO HOUSFY" UID                    (borra SOLO ese UID)

Salida: un JSON por stdout. Codigo de salida 0 = ok, 1 = error.
"""
import argparse, json, os, re, sys, time, uuid, mimetypes, urllib.parse, urllib.request, urllib.error, http.cookiejar

BASE = os.environ.get("PREVIJOB_WEBMAIL_URL", "https://webmail.previjob.com").rstrip("/")
DEFAULT_ENV_FILE = "/home/box/.config/previjob-webmail.env"
DEBUG = bool(os.environ.get("SOGO_DEBUG"))


def log(*a):
    if DEBUG:
        print("[sogo]", *a, file=sys.stderr)


class SogoError(Exception):
    pass


def load_credentials():
    user = os.environ.get("PREVIJOB_WEBMAIL_USER")
    pwd = os.environ.get("PREVIJOB_WEBMAIL_PASSWORD")
    path = os.environ.get("PREVIJOB_WEBMAIL_ENV_FILE", DEFAULT_ENV_FILE)
    if (not pwd) and os.path.isfile(path):
        mode = os.stat(path).st_mode & 0o077
        if mode:
            raise SogoError("El fichero de credenciales %s debe ser chmod 600" % path)
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            v = v.strip().strip('"').strip("'")
            if k.strip() == "PREVIJOB_WEBMAIL_USER" and not user:
                user = v
            if k.strip() == "PREVIJOB_WEBMAIL_PASSWORD":
                pwd = v
    if not pwd:
        raise SogoError("Falta PREVIJOB_WEBMAIL_PASSWORD (variable de entorno o fichero %s)" % path)
    return (user or "d.minguez@previjob.com"), pwd


def css_id(s):
    # equivalente a String.prototype.asCSSIdentifier de SOGo
    for ch, esc in [("_", "_U_"), (".", "_D_"), ("#", "_H_"), ("@", "_A_"), ("*", "_S_"), (":", "_C_"),
                    (",", "_CO_"), (" ", "_SP_"), ("'", "_SQ_"), ("&", "_AM_"), ("+", "_P_")]:
        s = s.replace(ch, esc)
    s = re.sub(r"[^\x00-\x7F]", "", s)
    if re.match(r"^\d+", s):
        s = "_" + s
    return s


def mailbox_rel(path):
    # path IMAP ("INBOX/Sub") -> "folderINBOX/folderSub"
    return "/".join("folder" + css_id(c) for c in path.split("/"))


class Sogo:
    def __init__(self, user, pwd):
        self.user, self.pwd = user, pwd
        self.cj = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cj))
        self.mail = None  # /SOGo/so/<user>/Mail

    def _xsrf(self):
        for c in self.cj:
            if c.name == "XSRF-TOKEN":
                return urllib.parse.unquote(c.value)
        return None

    def req(self, method, url, data=None, headers=None, raw=False, timeout=120):
        if not url.startswith("http"):
            url = BASE + url
        h = {"Accept": "application/json, text/plain, */*", "User-Agent": getattr(self, "ua", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36")}
        x = self._xsrf()
        if x:
            h["X-XSRF-TOKEN"] = x
        if headers:
            h.update(headers)
        if isinstance(data, (dict, list)):
            data = json.dumps(data).encode("utf-8")
            h["Content-Type"] = "application/json;charset=utf-8"
        r = urllib.request.Request(url, data=data, headers=h, method=method)
        try:
            resp = self.op.open(r, timeout=timeout)
            body = resp.read()
            status = resp.status
        except urllib.error.HTTPError as e:
            body = e.read()
            status = e.code
        log(method, url, status, len(body))
        if raw:
            return status, body
        txt = body.decode("utf-8", "replace")
        try:
            js = json.loads(txt) if txt.strip() else {}
        except ValueError:
            js = {"_text": txt[:300]}
        return status, js

    def login(self):
        UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
        self.ua = UA
        # igual que la pagina real: primero GET de la pagina de login (cookies), luego POST JSON
        self.req("GET", "/SOGo/", raw=True, headers={"User-Agent": UA, "Accept": "text/html"})
        st, js = self.req("POST", "/SOGo/connect",
                          {"userName": self.user, "password": self.pwd, "rememberLogin": 0},
                          {"User-Agent": UA, "Origin": BASE, "Referer": BASE + "/SOGo/"})
        if st != 200:
            raise SogoError("Login SOGo fallido (HTTP %s): %s" % (st, json.dumps(js)[:300]))
        # localizar la ruta del usuario
        r = urllib.request.Request(BASE + "/SOGo/so/", headers={"User-Agent": self.ua})
        resp = self.op.open(r, timeout=60)
        final = resp.geturl()
        m = re.search(r"/SOGo/so/([^/]+)/", final)
        who = urllib.parse.unquote(m.group(1)) if m else self.user
        self.mail = "/SOGo/so/%s/Mail" % urllib.parse.quote(who, safe="@")
        return True

    # ---- carpetas
    def mailboxes(self):
        st, js = self.req("GET", self.mail + "/0/view")
        if st != 200:
            raise SogoError("No se pudo listar carpetas (HTTP %s)" % st)
        lst = js.get("mailboxes") if isinstance(js, dict) else js
        out = []

        def walk(items):
            for m in items or []:
                out.append(m)
                walk(m.get("children"))
        walk(lst)
        return out

    def find_folder(self, name):
        boxes = self.mailboxes()
        norm = lambda s: re.sub(r"\s+", " ", s.strip()).lower()
        cands = [b for b in boxes if norm(b.get("path", "")) == norm(name) or norm(b.get("name", "")) == norm(name)
                 or norm(b.get("path", "")).endswith("/" + norm(name))]
        if not cands:
            raise SogoError("Carpeta no encontrada: %r. Carpetas: %s" % (name, [b.get("path") for b in boxes]))
        if len(cands) > 1:
            exact = [b for b in cands if norm(b.get("path", "")) == norm(name)]
            if len(exact) == 1:
                return exact[0]
            raise SogoError("Carpeta ambigua %r: %s" % (name, [b.get("path") for b in cands]))
        return cands[0]

    def sent_folder(self):
        for b in self.mailboxes():
            if b.get("type") == "sent":
                return b
        return self.find_folder("Sent")

    def folder_url(self, box):
        return "%s/0/%s" % (self.mail, mailbox_rel(box["path"]))

    def list_messages(self, box):
        st, js = self.req("POST", self.folder_url(box) + "/view",
                          {"sortingAttributes": {"sort": "date", "asc": 0}})
        if st != 200:
            raise SogoError("No se pudo listar %s (HTTP %s)" % (box.get("path"), st))
        heads = js.get("headers") or []
        rows = []
        if heads and isinstance(heads[0], list):
            names = heads[0]
            for r in heads[1:]:
                rows.append(dict(zip(names, r)))
        else:
            rows = [h for h in heads if isinstance(h, dict)]
        res = []
        for r in rows:
            uid = r.get("uid")
            subj = r.get("Subject") or r.get("subject")
            to = r.get("To") or r.get("to")
            res.append({"uid": uid, "subject": subj, "to": to, "hasAttachment": r.get("hasAttachment"),
                        "date": r.get("RelativeDate") or r.get("Date"), "size": r.get("Size")})
        uids = js.get("uids") or [x["uid"] for x in res]
        res.sort(key=lambda x: int(x["uid"]) if str(x["uid"]).isdigit() else 0, reverse=True)  # mas nuevos primero
        return res, [u for u in uids]

    # ---- envio
    def send(self, to, cc, bcc, subject, text, is_html, attachments):
        st, comp = self.req("GET", self.mail + "/0/compose")
        if not (200 <= st < 300) or not isinstance(comp, dict):
            raise SogoError("compose fallo (HTTP %s)" % st)
        log("compose", json.dumps(comp)[:300]); draft_id = comp.get("draftId") or comp.get("uid")
        mbpath = comp.get("mailboxPath") or "Drafts"
        if not draft_id:
            raise SogoError("compose no devolvio draftId: %s" % list(comp.keys()))
        durl = "%s/0/%s/%s" % (self.mail, mailbox_rel(mbpath), urllib.parse.quote(str(draft_id)))
        st, edit = self.req("GET", durl + "/edit")
        if not (200 <= st < 300) or not isinstance(edit, dict):
            raise SogoError("edit fallo (HTTP %s)" % st)
        uploaded = []
        for p in attachments:
            name = os.path.basename(p)
            ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
            boundary = "----sogo" + uuid.uuid4().hex
            content = open(p, "rb").read()
            body = (("--%s\r\nContent-Disposition: form-data; name=\"attachments\"; filename=\"%s\"\r\n"
                     "Content-Type: %s\r\n\r\n" % (boundary, name.replace('"', ''), ctype)).encode("utf-8")
                    + content + ("\r\n--%s--\r\n" % boundary).encode())
            st, js = self.req("POST", durl + "/save", body,
                              {"Content-Type": "multipart/form-data; boundary=" + boundary})
            if not (200 <= st < 300) or not isinstance(js, dict) or js.get("status") == "error":
                raise SogoError("Subida de adjunto %s fallo (HTTP %s) %s" % (name, st, str(js)[:200]))
            uploaded.append({"name": name, "bytes": len(content),
                             "server_attrs": (js.get("lastAttachmentAttrs") or [{}])[0].get("filename")})
        msg = dict(edit)
        msg.update({"to": to, "cc": cc, "bcc": bcc, "subject": subject, "text": text, "isHTML": bool(is_html)})
        msg.setdefault("from", edit.get("from") or self.user)
        before = None
        sent_box = self.sent_folder()
        _, before = self.list_messages(sent_box)
        st, js = self.req("POST", durl + "/send", msg)
        if not (200 <= st < 300) or (isinstance(js, dict) and js.get("status") not in (None, "success")):
            raise SogoError("send fallo (HTTP %s): %s" % (st, str(js)[:300]))
        # localizar en Enviados
        new_uid = None
        for _ in range(10):
            rows, after = self.list_messages(sent_box)
            diff = [u for u in after if u not in set(before)]
            match = [r for r in rows if r["uid"] in diff and (r["subject"] or "") == subject]
            if match:
                new_uid = match[0]["uid"]
                break
            if diff and len(diff) == 1:
                new_uid = diff[0]
                break
            time.sleep(1.5)
        return {"draftId": draft_id, "attachments": uploaded, "sent_folder": sent_box.get("path"),
                "sent_uid": new_uid}

    def move_message(self, src_box, uid, dst_box):
        """Mueve (moveMessages): copia al destino y quita de origen. Verifica en destino."""
        _, before = self.list_messages(dst_box)
        tried = []
        for folder in ("/" + mailbox_rel_id(dst_box), mailbox_rel_id(dst_box), "/" + dst_box["path"], dst_box["path"]):
            st, js = self.req("POST", self.folder_url(src_box) + "/moveMessages", {"uids": [uid], "folder": folder})
            tried.append((folder, st))
            if st == 200:
                _, after = self.list_messages(dst_box)
                new = [u for u in after if u not in set(before)]
                if new:
                    return {"moved": True, "dest": dst_box["path"], "dest_uid": new[0], "folder_param": folder}
            time.sleep(1)
        raise SogoError("No se pudo mover el mensaje a %s (intentos %s)" % (dst_box["path"], tried))

    def delete_message(self, box, uid, hard=True):
        st, js = self.req("POST", self.folder_url(box) + "/batchDelete",
                          {"uids": [uid], "withoutTrash": bool(hard)})
        return st == 200

    def download_attachments(self, box, uid, outdir):
        os.makedirs(outdir, exist_ok=True)
        st, js = self.req("GET", "%s/%s/view" % (self.folder_url(box), uid))
        files = []

        def walk(o):
            if isinstance(o, dict):
                if o.get("downloadURL") and o.get("filename") and o.get("type") == "UIxMailPartLinkViewer":
                    files.append(o)
                walk(o.get("content"))
            elif isinstance(o, list):
                for x in o:
                    walk(x)
        walk(js.get("parts"))
        out = []
        import hashlib
        for f in files:
            s2, data = self.req("GET", f["downloadURL"], raw=True)
            fn = os.path.join(outdir, os.path.basename(f["filename"]))
            open(fn, "wb").write(data)
            out.append({"file": fn, "bytes": len(data), "status": s2, "sha256": hashlib.sha256(data).hexdigest()})
        return out


def mailbox_rel_id(box):
    return "0/" + mailbox_rel(box["path"])


def main():
    ap = argparse.ArgumentParser(description="Enviar correo por SOGo (previjob) via HTTPS")
    ap.add_argument("--to", action="append", default=[])
    ap.add_argument("--cc", action="append", default=[])
    ap.add_argument("--bcc", action="append", default=[])
    ap.add_argument("--subject")
    ap.add_argument("--body", help="fichero con el cuerpo (.html = HTML, otro = texto plano)")
    ap.add_argument("--html", action="store_true", help="forzar cuerpo HTML")
    ap.add_argument("--adjunto", action="append", default=[])
    ap.add_argument("--archivar-en", help="carpeta SOGo donde MOVER el enviado (p.ej. 'GRUPO HOUSFY')")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--listar-carpetas", action="store_true")
    ap.add_argument("--listar-mensajes", metavar="CARPETA")
    ap.add_argument("--max", type=int, default=10)
    ap.add_argument("--descargar-adjuntos", nargs=2, metavar=("CARPETA", "UID"))
    ap.add_argument("--salida", default="/tmp/sogo_adjuntos")
    ap.add_argument("--borrar-mensaje", nargs=2, metavar=("CARPETA", "UID"))
    a = ap.parse_args()
    res = {"ok": False}
    try:
        send_mode = bool(a.to)
        if send_mode:
            if not a.subject or not a.body:
                raise SogoError("--subject y --body son obligatorios")
            if not os.path.isfile(a.body):
                raise SogoError("No existe --body %s" % a.body)
            for p in a.adjunto:
                if not os.path.isfile(p):
                    raise SogoError("No existe el adjunto %s" % p)
            if len(a.adjunto) > 15:
                raise SogoError("Demasiados adjuntos")
        user, pwd = load_credentials()
        s = Sogo(user, pwd)
        s.login()
        res["login"] = "ok"
        if a.listar_carpetas:
            res["carpetas"] = [{"path": b.get("path"), "name": b.get("name"), "type": b.get("type")} for b in s.mailboxes()]
        elif a.listar_mensajes:
            rows, _ = s.list_messages(s.find_folder(a.listar_mensajes))
            res["mensajes"] = rows[: a.max]
        elif a.descargar_adjuntos:
            res["adjuntos"] = s.download_attachments(s.find_folder(a.descargar_adjuntos[0]), a.descargar_adjuntos[1], a.salida)
        elif a.borrar_mensaje:
            res["borrado"] = s.delete_message(s.find_folder(a.borrar_mensaje[0]), a.borrar_mensaje[1])
        elif send_mode:
            text = open(a.body, encoding="utf-8").read()
            is_html = a.html or a.body.lower().endswith((".html", ".htm"))
            dst = s.find_folder(a.archivar_en) if a.archivar_en else None
            res["from"] = user
            res["to"], res["cc"] = a.to, a.cc
            res["subject"] = a.subject
            res["adjuntos"] = [{"name": os.path.basename(p), "bytes": os.path.getsize(p)} for p in a.adjunto]
            if dst:
                res["archivar_en"] = dst.get("path")
            if a.dry_run:
                res["dry_run"] = True
            else:
                r = s.send(a.to, a.cc, a.bcc, a.subject, text, is_html, a.adjunto)
                res.update(r)
                res["enviado"] = True
                if dst:
                    if not r.get("sent_uid"):
                        res["archivado"] = False
                        res["aviso"] = "Enviado, pero no se localizo en Enviados para archivarlo"
                    else:
                        res["archivado"] = s.move_message(s.sent_folder(), r["sent_uid"], dst)
        else:
            ap.print_help()
            return 1
        res["ok"] = True
    except SogoError as e:
        res["error"] = str(e)
    except Exception as e:  # noqa
        res["error"] = "%s: %s" % (type(e).__name__, e)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
