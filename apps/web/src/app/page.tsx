"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    api.me().then(() => router.replace("/app")).catch(() => router.replace("/login"));
  }, [router]);
  return <div className="grid h-full place-items-center text-sm text-stone-500">Loading…</div>;
}
