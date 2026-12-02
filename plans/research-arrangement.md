# Research: arrangement density ("too busy") for the producer agent

2026-12-01, after the overloaded melodic house run (plans/agent-v3-next.md section 3).

Core finding: LUFS, true peak and masking measure whether each part can be *heard*. Clutter is an *attention*
problem: too many clearly audible parts competing to be followed. Reference drops use 10-20 tracks but are
heard as 3-4 elements with one foreground. The failed drop: 3-4 melodic parts (lead, chops, 16th guitar,
mallet) in 2-5 kHz with different rhythms for all 16 bars, nothing entering or leaving.

## Rules (prompt-ready)

1. Decide what each section is about (one hook, vocal or bass riff); everything else supports it. Exactly one
   foreground part at a time; a second melodic part only answers in its gaps, never on top.
2. Count elements, not tracks: parts with the same rhythm are one element (a kit; a hook with a tight double).
   Aim for 3-4 at once (foundation kick+bass, groove, one lead, pad or fill); 5 rarely works.
3. Every part has one role: foundation, groove, harmony bed (sustained, background), lead (only one), fill
   (only in the lead's rests), FX (transitions only). No role, no part.
4. One part per register-and-rhythm slot: two parts in the same octave must clearly differ in rhythm or take
   turns, otherwise move one an octave or cut it. 2-5 kHz belongs to the lead.
5. Busy rhythm has one owner: over dense percussion (afro house, techno), melodic and harmonic parts use long
   notes and rests. No 16th-note pitched part on a dense percussion bed.
6. Leave space: the hook rests, fills go there, regular gaps (e.g. the last beats of every 4th bar).
7. Energy from contrast, not stacking: before the drop strip down to 1-2 sounds (no kick or bass), the drop
   brings back low end and hook.
8. Change something every 4-8 bars by entries, exits and swaps, not new layers. A 16-bar section where every
   part plays all 16 bars is a red flag.
9. A doubling must fuse (same rhythm, tight, lower); if it is heard as a separate part, cut it.
10. Mute test before finishing: from foundation plus lead, add parts back; if muting a part makes the hook
    clearer or the drop bigger, delete it. The idea must be obvious at low volume.
11. Too busy = a listener cannot tell what to follow. More than three things asking for attention: cut.

## Evidence (reliability)

- Owsinski, Music Producer's Handbook: "usually not more than four arrangement elements at the same time...
  three can work very well... very rarely five"; same rhythm = one element (rule of thumb).
- Huron 2001 "Tone and Voice" (Music Perception), limited density: experts' accuracy counting concurrent voices
  drops sharply from 3 to 4 voices (5 experts, 130 trials); 108 Bach works average ~3 heard streams. Onset
  synchrony fuses parts (supports "same rhythm = one element"). Real data, similar timbres.
- One lead at a time: iZotope, Tuts+, EDMProd (tutorial consensus).
- Track counts: KSHMR (SOS) drops "often just 15 to 20 tracks"; Zedd "the less elements you have the better";
  Attack Magazine deconstructions (Disclosure "Bang That" ~7-10 sources, mostly rhythm plus one vocal hook,
  "over-fussy is not what this kind of dancefloor demands"; Ame "Rej" ~14 at peak, mostly percussion).
- Afro house: a second percussion kit is normal (Native Instruments), so the melodic layer must be sparse.
  Dubstep: basses take the lead (Cymatics).
- Before the drop: "most sounds cut out except one or two", buildups ~7 bars (Smith 2021, MTO).
- Entries matter: instrument entrances were the strongest determinant of listening time (Janata et al. 2018).
- Masking in professional mixes is normal (Wichern et al., AES 2016, abstract only): passing masking checks
  says nothing about clutter.

## Measurable proxies (thresholds heuristic unless noted; calibrate on reference stems)

1. Active stems per bar (MedleyDB activity detection, Bittner 2014): over-counts, secondary only.
2. Elements per bar (primary): group stems with matching 16th onset vectors (Jaccard >= ~0.7) or drums;
   3-4 typical, 5 rare (Owsinski).
3. Foreground count: pitched, melodically active, non-pad elements within ~6 dB (partial loudness, 1-6 kHz) of
   the loudest; target 1, 2 only when taking turns.
4. Band co-occupancy: non-percussive stems within ~10 dB of the loudest per octave band; flag 3+ in 1-8 kHz.
5. Register-and-rhythm collision pairs: register within ~1 octave and onset synchrony < ~0.5; doubling flagged
   as redundant when its level is close to the original.
6. Turn-taking: activity-envelope correlation of the top two foreground parts; fraction of beats the lead rests.
7. Melodic onset density and 16th grid fill (an energy measure more than clutter; Heng et al. 2025).
8. Mid-band (500 Hz-5 kHz) flatness and crest of the mix: weakest, trend only.
9. Change rate: entries/exits per 4 and 8 bars; flag 8+ bars without change.
10. Section contrast: element count and low-end change pre-drop vs drop; Foote novelty at boundaries.
11. Foreground margin, also at -20 dB playback level.

## Links read

Owsinski: bobbyowsinskiblog.com/song-arrangement-elements/, prosoundweb.com/in-the-studio-considering-song-arrangement-elements/ ·
Mike Senior: soundonsound.com/techniques/mix-rescue-strong-arrangements · Zedd: soundonsound.com/people/producing-edm ·
KSHMR: soundonsound.com/people/kshmr-producing-edm · prosoundweb.com/in-the-studio-song-arrangement-101/ ·
gearnews.com/the-power-of-arrangement-studio/ · musicradar.com/news/less-is-more-minimalism-music ·
musicradar.com/how-to/10-ways-for-electronic-music-producers-to-create-better-arrangements ·
musicradar.com/how-to/make-a-killer-drop · musicradar.com/news/just-her-5-things-ive-learned-in-music-production ·
izotope.com/en/learn/9-tips-to-produce-an-edm-drop-that-hits-harder · music.tutsplus.com/10-tips-for-more-powerful-drops--cms-29673t ·
edmprod.com/3-tips-for-better-song-arrangements/ · magneticmag.com/2025/04/how-iorie-builds-tracks-that-last/ ·
cymatics.fm/blogs/production/how-to-make-dubstep · native-instruments.com/blogs/blog/afro-house-production-101 ·
attackmagazine.com/technique/deconstructed/{disclosure-bang-that, ame-rej, catz-n-dogz-gerd-janson-modern-romance}/ ·
attackmagazine.com/technique/beat-dissected/deep-afro-house/ · Huron 2001: musanim.com/articles/Huron.ToneAndVoice.2001.pdf ·
Smith 2021: mtosmt.org/issues/mto.21.27.2/mto.21.27.2.smith.pdf · Janata 2018: escholarship.org/uc/item/4bn224p3 ·
MedleyDB: archives.ismir.net/ismir2014/paper/000322.pdf · Ward/Reiss/Athwal 2012 (partial loudness, AES 133) ·
Heng et al. 2025/26 (Music Perception) · Foote novelty via Mueller FMP C4S4.
