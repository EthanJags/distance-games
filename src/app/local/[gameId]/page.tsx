import { notFound } from "next/navigation";
import { LocalClient } from "@/components/LocalClient";
import { getGame, isGameId } from "@/games/registry";
import { hasBot, supportsSeats } from "@/games/types";

/**
 * Hot-seat play. No room is created, nothing is stored, and the URL is the
 * whole state — so this page is shareable but not joinable, which is exactly
 * what "all of us on one keyboard" means.
 */
export default async function LocalPage({
  params,
  searchParams,
}: {
  params: Promise<{ gameId: string }>;
  searchParams: Promise<{ seats?: string; solo?: string }>;
}) {
  const { gameId } = await params;
  if (!isGameId(gameId)) notFound();

  const { seats, solo } = await searchParams;
  const game = getGame(gameId)!;
  const requested = Number(seats ?? 2);
  // A hand-typed seat count the game cannot deal is a 404, not a broken board.
  const seatCount = Number.isInteger(requested) ? requested : 2;
  if (!supportsSeats(game, seatCount)) notFound();

  // Solo needs an opponent the game itself can supply; without a bot there is
  // nothing to play against, so the URL is simply not a page.
  const wantsSolo = solo === "1";
  if (wantsSolo && !hasBot(game)) notFound();

  return <LocalClient gameId={gameId} seatCount={seatCount} solo={wantsSolo} />;
}
