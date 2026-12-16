"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useToast } from "@/lib/toast-context";
import { readAttachment, request, type IncomingShare } from "@/lib/native-share";

export function SharePreview({ send, upload, limit }: {
  send: (text: string) => Promise<boolean>;
  upload: (files: File[]) => Promise<boolean>;
  limit: number;
}) {
  const t = useTranslations("room");
  const { showToast } = useToast();
  const [pending, setPending] = useState<IncomingShare>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const receiver = window.PasteHereReceiver;
    if (!receiver) return;
    let active = true;
    // Defer until React has committed the mount, including Strict Mode's remount.
    queueMicrotask(async () => {
      if (!active) return;
      try {
        const share: IncomingShare = JSON.parse(await request(receiver, "preview"));
        if (!share.text && !share.files.length) throw new Error("Empty share");
        if (active) setPending(share);
      } catch {
        if (active) setFailed(true);
      }
    });
    return () => { active = false; receiver.onmessage = null; };
  }, []);

  if (!pending && !failed) return null;
  const receiver = window.PasteHereReceiver!;
  const close = () => receiver.postMessage("close");

  async function confirm(share: IncomingShare) {
    setBusy(true);
    try {
      if (share.text) {
        if (!await send(share.text)) return;
        setPending({ ...share, text: "" });
      }
      for (let i = index; i < share.files.length; i++) {
        const meta = share.files[i];
        const file = await readAttachment(receiver, i, meta, limit);
        if (!file) {
          showToast(t("tooLarge", { name: meta.name, max: Math.floor(limit / 1048576) }));
          setFailed(true);
          return;
        }
        if (!await upload([file])) return;
        // A retry must skip items already delivered to the room.
        setIndex(i + 1);
      }
      close();
    } catch {
      showToast(t("card.shareFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-line p-4">
      <h2 className="font-semibold">{t(failed ? "card.shareFailed" : "card.shareHere")}</h2>
      <div className="my-3 max-h-48 overflow-auto whitespace-pre-wrap break-all">
        {pending?.text}
        {pending?.files.slice(index).map((file, i) => <div key={i}>{file.name}</div>)}
      </div>
      <div className="flex justify-end gap-4">
        <button disabled={busy} onClick={close}>{t("list.cancel")}</button>
        {pending && !failed && (
          <button className="font-semibold text-accent" disabled={busy} onClick={() => confirm(pending)}>
            {busy ? t("card.uploading") : t("paste.send")}
          </button>
        )}
      </div>
    </section>
  );
}
