import { useState } from "react";

export function CreatorMark({ name }: { name: string }) {
  const [failed, setFailed] = useState(false);

  if (!name || failed) {
    return <span>{name}</span>;
  }

  return (
    <span
      className="inline-flex h-7 max-w-52 items-center rounded-sm bg-white/90 px-1.5 ring-1 ring-black/5"
      title={name}
    >
      <img
        src={`/api/creator-logos?name=${encodeURIComponent(name)}`}
        alt={name}
        className="h-5 w-auto max-w-48 object-contain drop-shadow-[0_0_1px_rgba(0,0,0,0.55)]"
        onError={() => setFailed(true)}
      />
    </span>
  );
}
