import React from 'react';
import {AbsoluteFill, useCurrentFrame} from 'remotion';
import {Rig} from './Rig';
import {Prop} from './Props';
import {Background} from './Backgrounds';
import {HandDrawn} from './HandDrawn';
import {OverviewShot} from './Overview';
import {Stickers} from './Stickers';
import {Bubbles} from './Bubbles';
import {Evidence} from './Evidence';
import {ChapterCard, LowerThird} from './Chapters';
import {Crowd} from './Crowd';
import {POSES, EMOTIONS, PROPS, BACKGROUNDS, CHARACTERS, ANIMATION_THEMES, HAND_DRAWN_TYPES, OVERVIEW_TYPES, STICKERS, BUBBLE_TYPES, NARRATOR_STYLES, EVIDENCE_TYPES, CHAPTER_DESIGNS, CROWD_MOODS, MUSIC_MOODS, WORLD_REGIONS, BEAT_KINDS} from './vocab.mjs';

// Dev-only contact sheet. Every pose, emotion, prop, background and character
// preset is drawn on one page so they can be checked by eye.
export const AnimationGallery: React.FC<{only?: string}> = ({only = 'all'}) => {
  const frame = useCurrentFrame();
  const theme = ANIMATION_THEMES[0];
  const show = (s: string) => only === 'all' || only === s;
  const cell = (label: string, node: React.ReactNode, key: string, w = 220, h = 190) => (
    <div key={key} style={{width: w, height: h, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 12, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', overflow: 'hidden'}}>
      <div style={{flex: 1, width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center'}}>{node}</div>
      <div style={{fontFamily: 'sans-serif', fontSize: 13, fontWeight: 700, padding: '5px 0', color: '#333'}}>{label}</div>
    </div>
  );
  const figure = (props: React.ComponentProps<typeof Rig>, size = 150) => (
    <svg viewBox="0 0 200 200" width={size} height={size} aria-hidden="true">
      <Rig {...props} frame={frame} />
    </svg>
  );
  return (
    <AbsoluteFill style={{background: theme.bg, padding: 28, fontFamily: 'sans-serif', overflow: 'hidden'}}>
      <div style={{fontSize: 34, fontWeight: 900, color: theme.ink, marginBottom: 12}}>Animation Studio gallery</div>
      {show('poses') && (
        <section style={{marginBottom: 14}}>
          <h3 style={{color: theme.ink, margin: '0 0 8px'}}>Poses ({POSES.length})</h3>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
            {POSES.map((p: {id: string; label: string}) => cell(p.label, figure({character: 'pip', pose: p.id, emotion: 'neutral', mouth: 'closed'}, 110), 'pose-' + p.id, 128, 140))}
          </div>
        </section>
      )}
      {show('emotions') && (
        <section style={{marginBottom: 14}}>
          <h3 style={{color: theme.ink, margin: '0 0 8px'}}>Emotions ({EMOTIONS.length})</h3>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
            {EMOTIONS.map((e: {id: string; label: string}) => cell(e.label, figure({character: 'maple', pose: 'talk', emotion: e.id, mouth: e.id === 'surprised' ? 'round' : 'wide'}, 110), 'emo-' + e.id, 128, 140))}
          </div>
        </section>
      )}
      {show('characters') && (
        <section style={{marginBottom: 14}}>
          <h3 style={{color: theme.ink, margin: '0 0 8px'}}>Characters ({CHARACTERS.length})</h3>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
            {CHARACTERS.map((c: {id: string; name: string}) => cell(c.name, figure({character: c.id, pose: 'wave', emotion: 'happy', mouth: 'smile'}, 96), 'char-' + c.id, 112, 128))}
          </div>
        </section>
      )}
      {show('props') && (
        <section style={{marginBottom: 14}}>
          <h3 style={{color: theme.ink, margin: '0 0 8px'}}>Props ({PROPS.length})</h3>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 6}}>
            {PROPS.map((p: {id: string; label: string}, i: number) => cell(p.label, <Prop id={p.id} color={['#ff6b6b', '#ffb703', '#48cae4', '#38b000', '#7b61ff'][i % 5]} />, 'prop-' + p.id, 88, 104))}
          </div>
        </section>
      )}
      {show('backgrounds') && (
        <section>
          <h3 style={{color: theme.ink, margin: '0 0 8px'}}>Backgrounds ({BACKGROUNDS.length})</h3>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
            {BACKGROUNDS.map((b: {id: string; label: string}) => (
              <div key={b.id} style={{width: 156, height: 116, border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', background: '#fff'}}>
                <div style={{height: 92}}><Background id={b.id} p={0.5} theme={{bg: theme.bg, ink: theme.ink, accent: '#ff6b6b', muted: theme.mute}} /></div>
                <div style={{fontSize: 12, fontWeight: 700, textAlign: 'center', padding: 3, color: '#333'}}>{b.label}</div>
              </div>
            ))}
          </div>
        </section>
      )}
      {show('v2') && (
        <section style={{marginTop: 14}}>
          <h3 style={{color: theme.ink, margin: '0 0 8px'}}>Visual pack v2</h3>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 6}}>
            {([
              ['Hand drawn', HAND_DRAWN_TYPES],
              ['Overview', OVERVIEW_TYPES],
              ['Stickers', STICKERS],
              ['Bubbles', BUBBLE_TYPES],
              ['Evidence', EVIDENCE_TYPES],
              ['Chapters', CHAPTER_DESIGNS],
              ['Crowd', CROWD_MOODS],
              ['Music', MUSIC_MOODS],
              ['Regions', WORLD_REGIONS],
              ['Beats', BEAT_KINDS],
            ] as Array<[string, Array<{id: string; label: string}>]>).map(([label, list]) => (
              <div key={label} style={{background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, padding: '6px 10px', maxWidth: 320}}>
                <div style={{fontSize: 13, fontWeight: 800, color: '#333'}}>{label} ({list.length})</div>
                <div style={{fontSize: 11, color: '#666'}}>{list.map((x) => x.id).join(', ')}</div>
              </div>
            ))}
          </div>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10}}>
            {HAND_DRAWN_TYPES.map((h: {id: string; label: string}, i: number) => (
              <div key={h.id} style={{width: 260, height: 180, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <HandDrawn items={[{type: h.id, text: h.id === 'text' ? 'Handwriting' : '', x: 0.5, y: 0.55}]} frame={26 + i} fps={30} theme={{ink: theme.ink, accent: '#ff6b6b'}} showHand={i === 0} />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>{h.label}</div>
              </div>
            ))}
            {OVERVIEW_TYPES.map((o: {id: string; label: string}, i: number) => (
              <div key={o.id} style={{width: 260, height: 220, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <OverviewShot
                  overview={{type: o.id, region: 'africa', title: o.id === 'timeline' ? 'Timeline' : '', events: o.id === 'timeline' ? [{label: 'Start', at: 0}, {label: 'Middle', at: 4}, {label: 'Now', at: 8}] : []}}
                  frame={40 + i * 6}
                  fps={30}
                  durationInFrames={150}
                  theme={{ink: theme.ink, accent: '#ff6b6b', muted: theme.mute}}
                />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>{o.label}</div>
              </div>
            ))}
            {STICKERS.map((st: {id: string; label: string}, i: number) => (
              <div key={st.id} style={{width: 120, height: 140, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <div style={{height: 112, position: 'relative'}}>
                  <Stickers stickers={[{id: st.id, x: 0.5, y: 0.5, attachTo: '', at: 0, duration: 8}]} frame={24 + i} fps={30} sceneDuration={10} theme={{ink: theme.ink, accent: '#ff6b6b'}} />
                </div>
                <div style={{fontSize: 12, fontWeight: 700, textAlign: 'center', color: '#333'}}>{st.label}</div>
              </div>
            ))}
            {BUBBLE_TYPES.map((b: {id: string; label: string}, i: number) => (
              <div key={b.id} style={{width: 300, height: 180, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <Bubbles
                  bubbles={[{type: b.id, character: 'pip', text: b.id === 'narrator' ? 'Narrator caption text' : 'Hello there!', style: ['bar', 'card', 'tape'][i % 3]}]}
                  frame={40 + i * 5}
                  fps={30}
                  anchors={{pip: {x: 0.55, y: 0.62}}}
                  theme={{ink: theme.ink, accent: '#ff6b6b', bg: theme.bg}}
                />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>{b.label}</div>
              </div>
            ))}
            {NARRATOR_STYLES.map((n: {id: string; label: string}, i: number) => (
              <div key={'n-' + n.id} style={{width: 300, height: 150, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <Bubbles
                  bubbles={[{type: 'narrator', character: '', text: 'Narrator caption', style: n.id}]}
                  frame={40 + i * 5}
                  fps={30}
                  theme={{ink: theme.ink, accent: '#ff6b6b', bg: theme.bg}}
                />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>Caption · {n.label}</div>
              </div>
            ))}
            {EVIDENCE_TYPES.map((e: {id: string; label: string}, i: number) => (
              <div key={e.id} style={{width: 300, height: 240, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <Evidence
                  evidence={[{type: e.id, title: e.id === 'document' ? 'Report' : (e.id === 'newspaper' ? 'The headline' : e.label), lines: ['First detail line', 'Second detail line']}]}
                  frame={40 + i * 5}
                  fps={30}
                  theme={{ink: theme.ink, accent: '#ff6b6b', bg: theme.bg}}
                  format="9:16"
                />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>{e.label}</div>
              </div>
            ))}
            {CHAPTER_DESIGNS.map((c: {id: string; label: string}, i: number) => (
              <div key={c.id} style={{width: 380, height: 220, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <ChapterCard chapter={{number: 2, title: 'The turning point', subtitle: 'A short subtitle', design: c.id, progress: true}} frame={30 + i * 5} fps={30} durationInFrames={150} theme={{ink: theme.ink, accent: '#ff6b6b', bg: theme.bg}} format="16:9" />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>{c.label}</div>
              </div>
            ))}
            <div style={{width: 380, height: 160, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
              <LowerThird lowerThird={{name: 'Ada Lovelace', place: 'London, England'}} frame={30} fps={30} theme={{ink: theme.ink, accent: '#ff6b6b', bg: theme.bg}} format="16:9" />
              <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>Lower third</div>
            </div>
            {CROWD_MOODS.map((m: {id: string; label: string}, i: number) => (
              <div key={m.id} style={{width: 260, height: 180, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <Crowd crowd={{count: 12, mood: m.id, style: i % 2 ? 'cartoon' : 'stickman'}} frame={20 + i * 4} fps={30} seed={'gallery-' + m.id} theme={{ink: theme.ink, accent: '#ff6b6b', muted: theme.mute}} opacity={1} />
                <div style={{position: 'absolute', bottom: 4, left: 0, right: 0, textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#333'}}>Crowd · {m.label}</div>
              </div>
            ))}
            {MUSIC_MOODS.map((m: {id: string; label: string}) => (
              <div key={m.id} style={{width: 180, height: 140, background: '#fff', border: '2px solid #e5e0d6', borderRadius: 10, overflow: 'hidden', position: 'relative'}}>
                <div style={{height: 108, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 3, padding: '0 12px 8px'}}>
                  {Array.from({length: 14}).map((_, i) => {
                    const h = 10 + Math.abs(Math.sin(i * 0.7 + m.id.length * 0.9 + m.id.charCodeAt(0))) * 62;
                    return <div key={i} style={{width: 6, height: h, background: ['#ff6b6b', '#ffb703', '#48cae4'][i % 3], borderRadius: 3}} />;
                  })}
                </div>
                <div style={{fontSize: 12, fontWeight: 700, textAlign: 'center', color: '#333'}}>Music · {m.label}</div>
              </div>
            ))}
          </div>
        </section>
      )}
    </AbsoluteFill>
  );
};
