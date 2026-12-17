import { notFound } from "next/navigation";
import { RoomClient } from "@/components/RoomClient";
import { GAME_LIST } from "@/games/registry";
import { seatsFor } from "@/games/types";
import { normalizeCode } from "@/lib/room";

export const dynamic = "force-dynamic";

export default async function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const code = normalizeCode(raw ?? "");
  if (code.length < 6) notFound();
  // The chooser's shelf. Only what it draws crosses to the client — engines stay here.
  const games = GAME_LIST.map((g) => ({
    id: g.id,
    name: g.name,
    tagline: g.tagline,
    estMinutes: g.estMinutes,
    seats: [...seatsFor(g)],
  }));
  return <RoomClient code={code} games={games} />;
}
