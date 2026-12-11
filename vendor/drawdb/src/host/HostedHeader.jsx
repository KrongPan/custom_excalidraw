/*
 * Hosted chrome for the drawDB editor header.
 *
 * The shell around the frame no longer has a separate top bar: the editor's
 * own header is the one bar, so the three actions that belong to the host
 * (leave the board, version history, download) live here. The back link is a
 * normal link; the other two talk to the shell with postMessage or the API.
 */
import { hostedBoardId, hostedOpenHistory } from "./hosted";

export function HostedLeading() {
  return (
    <a
      className="dsh-hbtn dsh-back"
      href="/"
      title="กลับไปที่ห้อง"
      aria-label="กลับไปที่ห้อง"
    >
      <i className="bi bi-chevron-left" aria-hidden="true" />
    </a>
  );
}

export function HostedActions() {
  const id = hostedBoardId();
  return (
    <div className="dsh-hactions">
      <button
        type="button"
        className="dsh-hbtn"
        data-hosted-action="history"
        onClick={hostedOpenHistory}
        title="ประวัติเวอร์ชัน"
        aria-label="ประวัติเวอร์ชัน"
      >
        <i className="bi bi-clock-history" aria-hidden="true" />
      </button>
      <a
        className="dsh-hbtn"
        href={`/api/boards/${encodeURIComponent(id)}/diagram/export`}
        download
        title="ดาวน์โหลด JSON"
        aria-label="ดาวน์โหลด JSON"
      >
        <i className="bi bi-download" aria-hidden="true" />
      </a>
    </div>
  );
}
