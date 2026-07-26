import { notFound } from "next/navigation";
import { RoomClient } from "@/components/RoomClient";
import { normalizeCode } from "@/lib/room";

export const dynamic = "force-dynamic";

export default async function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const code = normalizeCode(raw ?? "");
  if (code.length < 6) notFound();
  return <RoomClient code={code} />;
}
