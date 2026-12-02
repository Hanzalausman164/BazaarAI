"use client";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useState } from "react";
import ChatWidget from "@/components/ChatWidget";
import { api, type Store } from "@/lib/api";
import { Icon } from "@/components/ui";

export default function ChatPage() {
  const { store } = useParams<{ store: string }>();
  const [info, setInfo] = useState<Store>();

  useEffect(() => {
    api<Store[]>("/api/stores").then((s) => setInfo(s.find((x) => x.id === store))).catch(() => {});
  }, [store]);

  return (
    <div className="mx-auto max-w-2xl space-y-3">
      <div className="flex items-center justify-between">
        <Link href="/" className="btn btn-ghost btn-sm -ml-2"><Icon name="back" size={15} /> All stores</Link>
        <Link href={`/dashboard/${store}`} className="btn btn-ghost btn-sm"><Icon name="grid" size={15} /> Merchant view</Link>
      </div>
      <ChatWidget storeId={store} storeName={info?.name} vertical={info?.vertical} />
    </div>
  );
}
