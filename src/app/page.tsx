import { Lobby } from "@/components/Lobby";
import { GAME_LIST } from "@/games/registry";
import { hasBot, seatsFor } from "@/games/types";

export default function HomePage() {
  // Serialize only what the client needs — engines stay on the server.
  const games = GAME_LIST.map((g) => ({
    id: g.id,
    name: g.name,
    tagline: g.tagline,
    blurb: g.blurb,
    estMinutes: g.estMinutes,
    seats: [...seatsFor(g)],
    solo: hasBot(g),
  }));

  return <Lobby games={games} />;
}
