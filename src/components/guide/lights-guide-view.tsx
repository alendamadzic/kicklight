"use client";

import { ChevronLeftIcon, PlayIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { EffectCard } from "@/components/guide/effect-card";
import { SideToggle } from "@/components/match/side-toggle";
import { VirtualStrip } from "@/components/strip/virtual-strip";
import { buttonVariants } from "@/components/ui/button";
import { rgbToHex } from "@/engine/colors";
import type { Side } from "@/engine/model";
import { useEffectPreview } from "@/hooks/use-effect-preview";
import { useHueStatus } from "@/hooks/use-hue-status";
import { useLightSender } from "@/hooks/use-light-sender";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePreferences } from "@/hooks/use-preferences";
import {
  EFFECT_GUIDE,
  type GuideEntry,
  momentsOn,
  SPLIT_CAPTION,
  SWITCHABLE_MOMENTS,
} from "@/lib/effect-copy";
import { EFFECT_TINT } from "@/lib/ticker";
import { cn } from "@/lib/utils";

const other = (s: Side): Side => (s === "home" ? "away" : "home");

/**
 * "What the lights do", under Setup: every match event, what sets it off and what the
 * strip does, each one playable on a preview strip (and, if you like, on your own lights),
 * with a switch for whether it plays during matches.
 */
export function LightsGuideView() {
  const { prefs, update } = usePreferences();
  const muted = new Set(prefs.muted_effects);
  const setMoment = (event: string, on: boolean) => {
    const next = new Set(prefs.muted_effects);
    if (on) next.delete(event);
    else next.add(event);
    update({ muted_effects: [...next] });
  };
  const onCount = momentsOn(prefs.muted_effects);
  const total = SWITCHABLE_MOMENTS.length;
  const { script, colors, frame, playing, play, stop } = useEffectPreview(
    prefs.kit_overrides,
  );
  const [side, setSide] = useState<Side>("home");
  const sender = useLightSender();
  // With a strip linked, every example you play also plays on it. No switch: that's the point.
  const { result: hue } = useHueStatus();
  const connected =
    hue.phase === "ok" && hue.status.linked && hue.status.lightId != null;
  const { setEnabled } = sender;
  useEffect(() => {
    setEnabled(connected);
  }, [connected, setEnabled]);
  const wide = useMediaQuery("(min-width: 1024px)");

  const teams = {
    home: { short: script.home.short, color: rgbToHex(colors.home) },
    away: { short: script.away.short, color: rgbToHex(colors.away) },
  };

  const sideFor = (entry: GuideEntry, variant: "main" | "draw") => {
    if (entry.colour === "winner") return variant === "draw" ? null : side;
    if (entry.colour === "match") return null;
    return entry.plays.otherSide ? other(side) : side;
  };

  const fire = (entry: GuideEntry, variant: "main" | "draw") => {
    const fxSide = sideFor(entry, variant);
    play(`${entry.event}:${variant}`, entry.plays.effect, fxSide);
    sender.send({
      kind: "effect",
      effect: entry.plays.effect,
      side: fxSide,
      colors,
    });
  };

  const [playingEvent, playingVariant] = playing?.id.split(":") ?? [];
  const playingEntry = EFFECT_GUIDE.flatMap((s) => s.entries).find(
    (e) => e.event === playingEvent,
  );
  // Whose colour the row swatches show: the side each entry would play for.
  const swatchFor = (entry: GuideEntry) => {
    const s = entry.plays.otherSide ? other(side) : side;
    return teams[s].color;
  };

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-2">
        <Link
          href="/setup"
          className="-ml-1 flex w-fit items-center gap-0.5 rounded-md py-1 pr-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeftIcon className="size-4" />
          Setup
        </Link>
        <h1 className="kl-headline text-4xl sm:text-5xl">
          What the <span className="text-amber">lights</span> do
        </h1>
        <p className="max-w-[60ch] text-sm text-muted-foreground">
          Between moments your strip shows both kits, split by the stat you
          follow. When something happens, it plays one of these. Tap play to see
          any of them
          {connected ? " (it plays on your strip too)" : ""}, and switch off any
          you&apos;d rather your strip sat out.
        </p>
        <p className="text-sm font-semibold tabular-nums">
          {onCount === total
            ? `All ${total} moments on`
            : `${onCount} of ${total} moments on`}
          {onCount !== total ? (
            <button
              type="button"
              onClick={() => update({ muted_effects: [] })}
              className="ml-3 font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Turn all on
            </button>
          ) : null}
        </p>
      </header>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start lg:gap-8">
        <div className="flex flex-col gap-3 lg:sticky lg:top-[calc(4.5rem+env(safe-area-inset-top))] lg:z-20">
          <VirtualStrip
            frame={frame}
            label={
              playingEntry
                ? `Preview strip playing ${playingEntry.label}`
                : "Preview strip resting on the split"
            }
            className="aspect-[16/10]"
            screen={
              <div className="grid size-full place-items-center p-2">
                {playingEntry ? (
                  <span
                    key={playing?.id + String(playing?.startedAt)}
                    className="kl-display kl-fx-flash text-center text-[clamp(1rem,4.5vw,2rem)] leading-none"
                    style={{
                      color: "#fff",
                      textShadow: `0 0 18px ${EFFECT_TINT[playingEntry.plays.effect] ?? "#fff"}`,
                    }}
                  >
                    {playingEntry.label}
                  </span>
                ) : null}
              </div>
            }
          />
          <SideToggle
            side={side}
            onSideChange={setSide}
            home={teams.home}
            away={teams.away}
            label="Play for which team"
          />
          {wide ? (
            <p className="flex gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-sm">
              <span
                aria-hidden
                className="w-1.5 shrink-0 rounded-full bg-amber"
              />
              <span>{SPLIT_CAPTION}</span>
            </p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-7 lg:[&_button]:scroll-mt-24">
          {EFFECT_GUIDE.map((section) => (
            <section
              key={section.id}
              aria-labelledby={`guide-${section.id}`}
              className="flex flex-col gap-2.5"
            >
              <h2 id={`guide-${section.id}`} className="kl-headline text-2xl">
                {section.title}
              </h2>
              <ul className="flex flex-col gap-2">
                {section.entries.map((entry) => (
                  <EffectCard
                    key={entry.event}
                    entry={entry}
                    playing={playingEvent === entry.event}
                    playingVariant={
                      playingEvent === entry.event
                        ? (playingVariant ?? null)
                        : null
                    }
                    onPlay={(v) => fire(entry, v)}
                    onStop={stop}
                    teamColor={swatchFor(entry)}
                    enabled={!muted.has(entry.event)}
                    onEnabledChange={(on) => setMoment(entry.event, on)}
                  />
                ))}
              </ul>
            </section>
          ))}

          <Link
            href="/demo"
            className={buttonVariants({
              variant: "secondary",
              size: "lg",
              className: "h-12 self-start rounded-xl px-5",
            })}
          >
            <PlayIcon data-icon="inline-start" />
            See them in a demo match
          </Link>
        </div>
      </div>
    </div>
  );
}
