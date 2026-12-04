import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { isTrackReference, LiveKitRoom, RoomAudioRenderer, useConnectionState, useLocalParticipant, useTracks, VideoTrack } from '@livekit/components-react';
import { NameCard, NAME_CARD_BG, SpeakingRing } from './speaking';
import { NewPollDialog, PollResults } from './Poll';
import { pollMarks, usePoll, type TeacherPollView } from './pollState';
import { AvatarProvider, TEACHER_IDENTITY, useAvatarUrl, useTeacherTitle } from './avatars';
import { ConnectionState, Track } from 'livekit-client';
import { socket, setLessonCode, setAuthToken } from './socket';
import { HighFive } from './HighFive';
import { SeatingMap, type ClassActivity } from './SeatingMap';
import type { Marks, Seat, SeatNames } from './SeatingMap';
import { useTeacherSlides, BlockNotes, ExplainBoard, LessonPlan, LessonPreview, MaterialPanel, UnderstoodPanel, type TeacherSlides } from './LessonSlides';
import { ClassCamVideo, ClassCams, useClassCam, useClassCamsRoom, type CamsInfo } from './classCams';
import { MediaSetup, SidebarMediaToggles, VIDEO_MODE_LABELS, type DemoStart, type VideoMode } from './MediaSetup';
import { DemoBanner, DemoChoice, DemoFinished, SoloGuide, STANDALONE, soloPollDue, SOLO_CLASS_ID, SOLO_JOURNAL, SOLO_POLL, FAST_BLOCK, soloBlockOff, startSolo, type DemoEnd, type DemoTimes } from './demo';
import { DemoHints, forgetHints } from './demoHints';
import { BookingScreen, hasBookingLink } from './booking';
import { EndLessonDialog } from './EndLessonDialog';
import { StartLessonDialog } from './StartLessonDialog';
import { JournalDialog } from './JournalDialog';
import { PasswordInput } from './PasswordInput';
import { StudentName, StudentNames, useStudentName } from './studentNames';
import { forgetJournal, loadJournal, lockJournal, openJournalInMemory, seatPlanOf, updateJournal, useJournal } from './journal';
import { logIn, type Teacher } from './login';
import { ResetPassword } from './ResetPassword';
import { RecordButton, RecordingFinished } from './RecordingUI';
import { LessonMenu, NewTaskDialog, SampleLessonDialog, TaskMenu } from './TopMenu';
import { StageTimer, type TimerState } from './StageTimer';
import { useRecording } from './recording';
import { setRecordingNames, stopRecording } from './recording';
import { adoptTeacherProfile } from './teacherProfile';
import { LocalMediaSync, loadMediaPrefs, saveMediaPrefs, captureOptions } from './mediaCheck';
import type { MediaPrefs } from './mediaCheck';
import { playCallBell, playStageBeep } from './beep';
import { DemoVoice, demoSaid, demoVoiceHeard, useDemoLegs, useDemoSpeaker, type SheetPlace } from './DemoVoice';
import { BoardsKeeper, BoardsMap, WorkViewSwitch, useWorkView } from './BoardsMap';
import { LegsGhost } from './demoLegs';
import { DemoOff } from './DemoOff';
import { HandsPanel, useHands } from './HandsPanel';

interface LivekitInfo {
  url: string;
  token: string;
  room: string;
  quiet?: boolean; // in a group's room unseen and unheard
}

type Stage = 'waiting' | 'group' | 'individual' | 'pairs' | 'fours';

interface Participant {
  id: string;
  name: string;
  role: 'teacher' | 'student';
  livekitRoom: string | null;
  avatar?: string | null;
}

interface LessonState {
  stage: Stage;
  atDesks?: boolean;
  videoMode?: VideoMode;
  timerEndsAt: number | null;
  timer?: TimerState;
  demo?: DemoTimes | null;
  now?: number;
  participants: Participant[];
}

const backToSeats: CSSProperties = {
  marginTop: 6, padding: '6px', borderRadius: 6, border: '1px solid #c9b99c', cursor: 'pointer', background: '#fff', color: '#555', fontSize: 11, textAlign: 'center', flexShrink: 0,
};

const LESSON_STAGES: { value: Stage; label: string }[] = [
  { value: 'group',      label: 'Объяснение' },
  { value: 'individual', label: 'Индивидуально' },
  { value: 'pairs',      label: 'Пары' },
  { value: 'fours',      label: 'Четвёрки' },
];

/** A student's camera in the teacherSees mode comes from another room than the pair's */
function PairCamOrName({ identity, name: shown, self }: { identity: string; name: string; self?: boolean }) {
  const cam = useClassCam(identity);
  const student = useStudentName(shown);
  const title = useTeacherTitle();
  const name = self ? title : student;
  const selfAvatar = useAvatarUrl(TEACHER_IDENTITY);
  if (cam) return <><ClassCamVideo track={cam} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /><PairTileName identity={identity} name={name} /></>;
  // the teacher without video: their picture fills the tile, as on the class map
  if (self && selfAvatar) return (
    <div style={{ width: '100%', height: '100%', background: NAME_CARD_BG }}>
      <img src={selfAvatar} alt={name} title={name} data-testid="self-avatar" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
    </div>
  );
  return <NameCard name={name} identity={identity} />;
}

/** The teacher in a group's room quietly: a detective in place of their own picture, until «Войти открыто» */
function DetectiveCard() {
  const title = useTeacherTitle();
  return (
    <div data-testid="quiet-detective" title="Вы здесь тихо: группа вас не видит и не слышит" style={{
      width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
      background: NAME_CARD_BG, color: '#444', fontWeight: 'bold', textAlign: 'center', padding: 6, boxSizing: 'border-box',
    }}>
      <svg viewBox="0 0 100 100" style={{ height: '62%', maxWidth: '80%' }} role="img" aria-label="Детектив">
        {/* trench coat with its collar up */}
        <path d="M14 100 C14 80 26 70 50 70 C74 70 86 80 86 100 Z" fill="#8a6a45" />
        <path d="M30 74 L50 96 L70 74 L60 70 L50 82 L40 70 Z" fill="#6e5234" />
        <path d="M44 72 L50 82 L56 72 Z" fill="#f2e6d0" />
        {/* face */}
        <ellipse cx="50" cy="48" rx="17" ry="20" fill="#e9b98f" />
        {/* hat: brim and crown with a band */}
        <ellipse cx="50" cy="33" rx="31" ry="6" fill="#1c1c1c" />
        <path d="M33 33 C33 16 38 10 50 10 C62 10 67 16 67 33 Z" fill="#262626" />
        <path d="M33.5 27 H66.5 V32 H33.5 Z" fill="#6b1e1e" />
        {/* dark glasses */}
        <path d="M31 43 H69" stroke="#111" strokeWidth="2.2" />
        <path d="M33 42 H48 C48 50 45 53 40.5 53 C36 53 33 50 33 42 Z" fill="#111" />
        <path d="M52 42 H67 C67 50 64 53 59.5 53 C55 53 52 50 52 42 Z" fill="#111" />
        <path d="M36 45 H40 M55 45 H59" stroke="#fff" strokeOpacity="0.45" strokeWidth="1.3" strokeLinecap="round" />
        {/* moustache */}
        <path d="M38 60 C42 55 47 56 50 58.5 C53 56 58 55 62 60 C57 59.5 53 61 50 61 C47 61 43 59.5 38 60 Z" fill="#3a2614" />
      </svg>
      <span style={{ fontSize: 12 }}>{title}</span>
    </div>
  );
}

/** Over video; a tile without video has the name on its card */
function PairTileName({ identity, name, self }: { identity: string; name?: string; self?: boolean }) {
  const title = useTeacherTitle();
  if (self) name = title;
  return (
    <div style={{ position: 'absolute', bottom: 3, left: 0, right: 0, textAlign: 'center', fontSize: 10, color: '#fff', textShadow: '0 1px 2px rgba(0,0,0,0.8)', pointerEvents: 'none' }}>
      {name ?? <StudentName identity={identity} />}
    </div>
  );
}

/** The explanation is on its last slide (or has none) */
function onLastSlide(slides: TeacherSlides): boolean {
  const st = slides.state;
  const blocks: { id: string; slides?: unknown[] }[] = (slides.local ?? slides.material)?.blocks ?? [];
  const count = (st.active && blocks.find(b => b.id === st.blockId)?.slides?.length) || 0;
  return count === 0 || st.index >= count - 1;
}

/** The microphone in the «Говорить всем» room follows the button (LiveKitRoom's own `audio` is read only on connecting) */
function VoiceMic({ on }: { on: boolean }) {
  const { localParticipant } = useLocalParticipant();
  const connected = useConnectionState() === ConnectionState.Connected;
  useEffect(() => {
    if (connected) localParticipant.setMicrophoneEnabled(on).catch(e => console.error('voice mic:', e));
  }, [connected, on, localParticipant]);
  return null;
}

/** A comic-style speech bubble to the left of a tile, its tail pointing at it. It covers the board on a
 *  small screen: a tap folds it into a small round 💬, a tap on that opens it again */
/** A part of a call's question: whose, and the voiced lines it is said in */
interface Say { who: string; text: string; ids?: string[] }

function SpeechBubble({ text, small = false }: { text: string; small?: boolean }) {
  const [folded, setFolded] = useState(small);
  if (folded) return (
    <button data-testid="speech-bubble-folded" onClick={() => setFolded(false)} title="Что спросил ученик" style={{
      position: 'absolute', right: 'calc(100% + 8px)', top: '50%', transform: 'translateY(-50%)', zIndex: 20,
      width: 40, height: 40, borderRadius: '50%', border: '2px solid #222', background: '#fff', fontSize: 18, cursor: 'pointer',
      boxShadow: '0 3px 10px rgba(0,0,0,0.25)', padding: 0,
    }}>💬</button>
  );
  return (
    <div data-testid="speech-bubble" onClick={() => setFolded(true)} title="Свернуть" style={{ cursor: 'pointer',
      position: 'absolute', right: 'calc(100% + 18px)', top: '50%', transform: 'translateY(-50%)', width: 270, zIndex: 20,
      background: '#fff', color: '#222', border: '2px solid #222', borderRadius: 18, padding: '10px 14px',
      fontSize: 15, lineHeight: 1.35, textAlign: 'left', boxShadow: '0 3px 10px rgba(0,0,0,0.25)',
    }}>
      <span aria-hidden style={{ position: 'absolute', top: 4, right: 10, fontSize: 14, color: '#999' }}>×</span>
      {text}
      {/* the tail: a dark triangle with a white one over it */}
      <div style={{ position: 'absolute', right: -14, top: '50%', marginTop: -10, width: 0, height: 0, borderTop: '10px solid transparent', borderBottom: '10px solid transparent', borderLeft: '14px solid #222' }} />
      <div style={{ position: 'absolute', right: -10, top: '50%', marginTop: -7, width: 0, height: 0, borderTop: '7px solid transparent', borderBottom: '7px solid transparent', borderLeft: '10px solid #fff' }} />
    </div>
  );
}

/** task: the block's task, shown above the sheet as the students see it;
 *  ask: what a student called about (the solo demo), in a speech bubble by their tile */
/** A tile in the room's column: 4:3 at most, all of them lower alike when the column is short */
const TILE: CSSProperties = { flex: '1 1 0', minHeight: 0, maxHeight: 123 };

function TeacherPairContent({ onLeave, others, sheet, task, ask, quiet, onReveal, reply, elsewhere, onGo, roomKey, legs }: {
  onLeave: () => void; others: string[]; sheet: ReactNode; task?: string; ask?: Say[] | null;
  quiet?: boolean; onReveal?: () => void;
  /** the solo demo: the group waits for the teacher's answer — the ready one (its text), or in the teacher's own words */
  reply?: { text: string; onAnswer: (ready: boolean) => void } | null;
  /** other groups calling the teacher meanwhile: who, and how to get there */
  elsewhere?: { room: string; names: string[] }[]; onGo?: (room: string) => void;
  /** this room, as the server names it */
  roomKey?: string;
  /** the solo demo: pale blinking legs over the board (Pythagoras for AB and AO) */
  legs?: SheetPlace | null;
}) {
  // with placeholders: without video everyone still gets a tile with their name
  const cameraTracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }], { onlySubscribed: false });
  const speaker = useDemoSpeaker(roomKey ?? null); // the solo demo: whose voiced line is on
  const lit = (on: boolean): CSSProperties => (on ? { boxShadow: '0 0 0 3px #2ecc71, 0 0 14px rgba(46,204,113,0.8)' } : {});

  return (
    <div style={{ height: '100%', display: 'flex', overflow: 'hidden', position: 'relative' }}>
      {/* Board, with the task above it as the students have it */}
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {quiet && (
          <div data-testid="quiet-bar" style={{
            flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '6px 6px 0', padding: '6px 12px',
            background: '#eef3ea', border: '1px solid #c7d8bd', borderRadius: 6, fontSize: 13, color: '#3d5a2e',
          }}>
            <span>Вы здесь тихо: группа вас не видит и не слышит, доска только для просмотра.</span>
            <button data-testid="quiet-reveal" onClick={onReveal} style={{
              marginLeft: 'auto', padding: '4px 12px', borderRadius: 5, border: '1px solid #8fb07a', background: '#fff',
              color: '#3d5a2e', cursor: 'pointer', fontSize: 13,
            }}>Войти открыто</button>
          </div>
        )}
        {task && (
          <div data-testid="room-task" style={{
            flexShrink: 0, maxHeight: '30%', overflowY: 'auto', padding: '8px 12px', whiteSpace: 'pre-wrap', margin: '6px 6px 0',
            fontSize: 15, lineHeight: 1.4, color: '#222', background: '#f1f5fb', borderRadius: 6, textAlign: 'left',
          }}>{task}</div>
        )}
        {elsewhere?.map(c => (
          <div key={c.room} data-testid="call-elsewhere" style={{
            flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, margin: '6px 6px 0', padding: '6px 12px',
            background: '#fdecea', border: '1px solid #f3b3ab', borderRadius: 6, fontSize: 14, color: '#7a2318',
          }}>
            <span>🔔 Вас зовут: {c.names.join(' и ') || 'другая группа'}</span>
            <button data-testid="call-elsewhere-go" onClick={() => onGo?.(c.room)} style={{
              padding: '4px 12px', borderRadius: 5, border: 'none', background: '#e74c3c', color: '#fff', cursor: 'pointer', fontSize: 13,
            }}>Перейти</button>
          </div>
        ))}
        {reply && (
          <div data-testid="demo-reply" style={{
            flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '6px 6px 0', padding: '8px 12px',
            background: '#fff6dd', border: '1px solid #f1d58a', borderRadius: 6, fontSize: 14, color: '#333',
          }}>
            <span style={{ flex: '1 1 260px' }}>Ответ: «{reply.text}»</span>
            <button data-testid="demo-reply-ready" onClick={() => reply.onAnswer(true)} style={{
              padding: '6px 12px', borderRadius: 5, border: 'none', background: '#27ae60', color: '#fff', cursor: 'pointer', fontSize: 13,
            }}>Сказать этот ответ</button>
            <button data-testid="demo-reply-own" onClick={() => reply.onAnswer(false)} style={{
              padding: '6px 12px', borderRadius: 5, border: '1px solid #ccc', background: '#fff', color: '#333', cursor: 'pointer', fontSize: 13,
            }}>Я ответил(а) сам(а)</button>
          </div>
        )}
        <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>{sheet}{legs && <LegsGhost at={legs} />}</div>
      </div>

      {/* Right column: cameras + back button */}
      <div style={{ width: 180, display: 'flex', flexDirection: 'column', gap: 8, padding: 8, background: '#1a1a1a', justifyContent: 'center' }}>
        {cameraTracks.map(t => (
          <div key={t.participant.identity} style={{ position: 'relative', ...TILE, borderRadius: 6, overflow: 'hidden', background: '#222', ...lit(t.participant.isLocal && speaker === 'Teacher') }}>
            {quiet && t.participant.isLocal
              ? <DetectiveCard />
              : isTrackReference(t) && !t.publication.isMuted
              ? <VideoTrack trackRef={t} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              : <PairCamOrName identity={t.participant.identity} name={t.participant.name || t.participant.identity} self={t.participant.isLocal} />}
            <SpeakingRing identity={t.participant.identity} />
            {isTrackReference(t) && !t.publication.isMuted && <PairTileName identity={t.participant.name || t.participant.identity} self={t.participant.isLocal} />}
          </div>
        ))}
        {others.map(name => (
          <div key={name} style={{ position: 'relative', ...TILE }}>
            <div style={{ position: 'relative', borderRadius: 6, overflow: 'hidden', background: '#222', height: '100%', transition: 'box-shadow 0.2s', ...lit(speaker === name) }}>
              <NameCard name={name} identity={name} />
            </div>
            {ask?.filter(a => a.who === name).map(a => {
              // each opens as its words are said, and folds when they are over, not to lie over the board
              const said = a.ids ? demoSaid(roomKey ?? '', a.ids) : 'now';
              return said === 'no' ? null : <SpeechBubble key={a.text + said} text={a.text} small={said === 'over'} />;
            })}
          </div>
        ))}
        <div style={{ marginTop: 'auto' }}>
          <button
            data-hint="room-back"
            onClick={onLeave}
            style={{
              width: '100%', padding: '8px 0', borderRadius: 6, border: 'none',
              background: '#2e2e3e', color: '#aaa', cursor: 'pointer', fontSize: 13,
            }}
          >
            ← Назад
          </button>
        </div>
      </div>
    </div>
  );
}

/** The number of seats: arrows by a desk (4 seats), always on screen (the browser's own ones hide
 *  until hovered, and tablets have none); applied by «ОК» */
function CapacityInput({ initial, min = 4, onSet }: { initial: number; min?: number; onSet: (n: number) => void }) {
  const [value, setValue] = useState(String(initial));
  const n = Number(value) || 0;
  const step = (d: number) => setValue(String(Math.min(Math.max(Math.round(n / 4) * 4 + d, min), 32)));
  const arrow: CSSProperties = {
    flex: 1, width: 20, padding: 0, border: 'none', background: '#efe6d6', color: '#555', cursor: 'pointer', fontSize: 8, lineHeight: 1,
  };
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      <div style={{ display: 'flex', border: '1px solid #c9b99c', borderRadius: 4, overflow: 'hidden', background: '#fff' }}>
        <input
          className="no-spin"
          type="number"
          value={value}
          onChange={e => setValue(e.target.value)}
          min={min} max={32} step={4}
          style={{ width: 36, padding: '4px 6px', border: 'none', outline: 'none', background: '#fff', color: '#222', fontSize: 13 }}
          onKeyDown={e => { if (e.key === 'Enter') onSet(Number(value)); }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, background: '#c9b99c' }}>
          <button data-testid="seats-up" aria-label="Больше мест" disabled={n >= 32} onClick={() => step(4)} style={{ ...arrow, opacity: n >= 32 ? 0.4 : 1 }}>▲</button>
          <button data-testid="seats-down" aria-label="Меньше мест" disabled={n <= min} onClick={() => step(-4)} style={{ ...arrow, opacity: n <= min ? 0.4 : 1 }}>▼</button>
        </div>
      </div>
      <button
        onClick={() => onSet(Number(value))}
        style={{ flex: 1, padding: '4px 6px', borderRadius: 4, border: 'none', background: '#4a90e2', color: '#fff', cursor: 'pointer', fontSize: 12 }}
      >
        ОК
      </button>
    </div>
  );
}

type GroupMode = 'board' | 'screen';

const GROUP_MODE_LABELS: Record<GroupMode, string> = { board: 'Доска', screen: 'Экран' };

/** `pick` grows when the teacher asks for another screen; a closed picker takes them back to the board */
function ScreenShareSync({ active, pick, onCancel }: { active: boolean; pick: number; onCancel: () => void }) {
  const { localParticipant } = useLocalParticipant();
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    let stale = false;
    (async () => {
      if (active && pick) await localParticipant.setScreenShareEnabled(false);
      await localParticipant.setScreenShareEnabled(active);
    })().catch(() => { if (!stale && active) cancel.current(); });
    return () => { stale = true; };
  }, [active, pick, localParticipant]);
  return null;
}

function StudentGrid({ seatsLocked, students, stage, atDesks, seats, hasLivekit, groupMode, callingRooms, onJoinPair, onMute, lessonCode, slidesView, names, marks, mapOpen, waiting, activity, poll, slides }: { slides: TeacherSlides; poll: TeacherPollView | null; activity: ClassActivity | null; students: Participant[]; stage: Stage; atDesks?: boolean; seats: Seat[]; hasLivekit: boolean; groupMode: GroupMode; callingRooms: Set<string>; onJoinPair: (room: string, toTalk?: boolean) => void; onMute: (name: string) => void; lessonCode: string; slidesView: ReactNode; names: SeatNames; marks: Marks; mapOpen: boolean; waiting: string[]; seatsLocked?: boolean }) {
  const [workView, setWorkView] = useWorkView();
  if (stage === 'waiting') {
    return <SeatingMap seats={seats} showSelf={hasLivekit} readOnly={seatsLocked} callingRooms={callingRooms} onJoinPair={onJoinPair} onMute={onMute} lessonCode={lessonCode} names={names} marks={marks} waiting={waiting} atDesks={atDesks} />;
  }

  if (stage === 'group' && poll) {
    // a poll: the answers so far, and on the map who answered what
    return (
      <div data-testid="poll-view" style={{ height: '100%', overflowY: 'auto', padding: 16, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PollResults poll={poll} students={students.length} compact={STANDALONE} />
        <SeatingMap seats={seats} showSelf={hasLivekit} readOnly lessonCode={lessonCode} names={names} answers={pollMarks(poll)} waiting={waiting} />
      </div>
    );
  }

  if (stage === 'group') {
    // Everyone is in the main room: a move takes effect when the next block splits the class
    if (mapOpen) return <SeatingMap seats={seats} showSelf={hasLivekit} noRemove readOnly={seatsLocked} callingRooms={callingRooms} onJoinPair={onJoinPair} lessonCode={lessonCode} names={names} marks={marks} waiting={waiting} />;
    if (groupMode === 'board') return <>{slidesView}</>;
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#aaa', fontSize: 15 }}>
        Трансляция экрана запущена
      </div>
    );
  }

  if (students.length === 0) {
    return <div style={{ color: '#aaa', padding: 32 }}>Нет подключённых учеников</div>;
  }

  if (stage === 'individual' || stage === 'pairs' || stage === 'fours') {
    if (workView === 'boards' && seats.length > 0) return <BoardsMap seats={seats} stage={stage} slides={slides} callingRooms={callingRooms} onJoinPair={onJoinPair} lessonCode={lessonCode} marks={marks} waiting={waiting} activity={activity} view={workView} onView={setWorkView} showSelf={hasLivekit} />;
    return <SeatingMap seats={seats} showSelf={hasLivekit} readOnly callingRooms={callingRooms} onJoinPair={onJoinPair} onMute={onMute} lessonCode={lessonCode} names={names} marks={marks} joinStage={stage} waiting={waiting} activity={activity} corner={<WorkViewSwitch view={workView} onView={setWorkView} />} />;
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: 16 }}>
      {students.map(s => <StudentTile key={s.id} name={s.name} />)}
    </div>
  );
}


const TEACHER_KEY = 'teacher';
const TOKEN_KEY = 'teacherToken';
const tabStyle = (on: boolean): CSSProperties => ({
  padding: '3px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 14,
  border: on ? '1px solid #c9b99c' : '1px solid transparent', background: on ? '#fff' : 'transparent', color: on ? '#222' : '#666',
});
const GROUP_GAP = 24; // between groups of controls in the sidebar
const CLASS_KEY = 'journalClass'; // a random id, tells nothing about the class
const DEMO_KEY = 'demoLesson'; // the running demo lesson: a page reload comes back to it
const JOURNAL_IDLE_MS = (Number(import.meta.env.VITE_JOURNAL_IDLE_MINUTES) || 60) * 60 * 1000;

function loadSavedTeacher(): Teacher | null {
  try {
    const raw = localStorage.getItem(TEACHER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function loadSavedToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

function loadSavedDemo(): DemoStart | null {
  // the standalone demo's lesson server lives in the page: after a reload it's a new one, the old lesson is gone
  if (STANDALONE) return null;
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveDemo(demo: DemoStart | null) {
  try {
    if (demo) localStorage.setItem(DEMO_KEY, JSON.stringify(demo));
    else localStorage.removeItem(DEMO_KEY);
  } catch { /* private mode: only the return after a reload is lost */ }
}

const formScreenStyle: CSSProperties = {
  height: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center',
  justifyContent: 'center', gap: 12, fontFamily: 'sans-serif', padding: 24, boxSizing: 'border-box',
};
const formInputStyle: CSSProperties = {
  fontSize: 16, padding: 10, borderRadius: 6, border: '1px solid #ccc', width: 240, boxSizing: 'border-box',
};
const formButtonStyle: CSSProperties = {
  fontSize: 16, padding: '10px 24px', borderRadius: 6, border: 'none',
  background: '#4a90e2', color: '#fff', cursor: 'pointer', width: 240,
};

function LoginForm({ onLogin, onDemo }: { onLogin: (teacher: Teacher, token: string, wrapKey: CryptoKey) => void; onDemo: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [forgot, setForgot] = useState(false);

  async function submit() {
    if (!email.trim() || !password) return;
    setError('');
    setLoading(true);
    try {
      const result = await logIn(email, password);
      if (!result.ok) {
        setError(result.error === 'tooMany' ? 'Слишком много попыток — подождите минуту и попробуйте снова' : 'Неверный email или пароль');
        return;
      }
      onLogin(result.teacher, result.token, result.wrapKey);
    } catch {
      setError('Не удалось подключиться к серверу');
    } finally {
      setLoading(false);
    }
  }

  if (forgot) {
    return (
      <div style={formScreenStyle}>
        <ResetPassword initialEmail={email} inputStyle={formInputStyle} buttonStyle={formButtonStyle}
          onBack={() => setForgot(false)} onLogin={onLogin} />
      </div>
    );
  }

  return (
    <div style={formScreenStyle}>
      <h2 style={{ margin: 0 }}>Кооперативное обучение</h2>
      <input
        value={email}
        onChange={e => setEmail(e.target.value)}
        placeholder="Email"
        autoCapitalize="none"
        style={formInputStyle}
      />
      <PasswordInput
        value={password}
        onChange={e => setPassword(e.target.value)}
        placeholder="Пароль"
        onKeyDown={e => { if (e.key === 'Enter') submit(); }}
        style={formInputStyle}
      />
      {error && <div style={{ color: '#e74c3c', fontSize: 13 }}>{error}</div>}
      <button onClick={submit} disabled={loading || !email.trim() || !password} style={formButtonStyle}>
        {loading ? 'Вход…' : 'Войти'}
      </button>
      <button data-testid="forgot-open" onClick={() => setForgot(true)} style={{
        border: 'none', background: 'transparent', color: '#4a90e2', cursor: 'pointer', fontSize: 14, padding: 0,
      }}>Забыли пароль?</button>
      <button data-testid="demo-open" onClick={onDemo} style={{ ...formButtonStyle, background: 'transparent', color: '#4a90e2', border: '1px solid #4a90e2' }}>
        Попробовать без регистрации
      </button>
    </div>
  );
}

function StudentTile({ name: identity, color }: { name: string; color?: string }) {
  const name = useStudentName(identity);
  return (
    <div style={{
      width: 90,
      background: '#fff',
      borderRadius: 6,
      padding: '8px 4px',
      textAlign: 'center',
      fontSize: 12,
      borderTop: `3px solid ${color ?? '#ddd'}`,
    }}>
      <div style={{
        width: 36, height: 36, borderRadius: '50%',
        background: color ?? '#ccc',
        margin: '0 auto 6px',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: '#fff', fontWeight: 'bold', fontSize: 15,
      }}>
        {name[0]?.toUpperCase()}
      </div>
      {name}
    </div>
  );
}

function journalLabel(status: ReturnType<typeof useJournal>['status'], className?: string): string {
  if (status === 'locked') return '🔒 Открыть профиль';
  if (status === 'none') return '👤 Создать профиль';
  if (status === 'open') return className ? `📒 Журнал: ${className}` : '📒 Выбрать журнал класса';
  return '👤 Профиль';
}

export default function App() {
  const [teacher, setTeacher] = useState<Teacher | null>(loadSavedTeacher);
  const [token, setToken] = useState<string | null>(loadSavedToken);
  const [demo, setDemoState] = useState<DemoStart | null>(loadSavedDemo);
  function setDemo(d: DemoStart | null) { setDemoState(d); saveDemo(d); }
  // null: not in the demo; 'choice': alone or with a class; 'book': the booking screen
  const [demoScreen, setDemoScreen] = useState<'choice' | 'book' | null>(() =>
    loadSavedDemo() ? null : hasBookingLink() ? 'book' : STANDALONE || new URLSearchParams(location.search).has('demo') ? 'choice' : null);
  const [demoEnd, setDemoEnd] = useState<DemoEnd | null>(null);
  const lessonToken = demo?.token ?? token; // a demo lesson is run with its own token, not an account's
  const [lessonCode, setLessonCodeReady] = useState<string | null>(demo?.code ?? null);
  const [lessonError, setLessonErrorState] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [media, setMediaState] = useState<MediaPrefs>(loadMediaPrefs);
  function setMedia(p: MediaPrefs) { setMediaState(p); saveMediaPrefs(p); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const roomOptions = useMemo(() => captureOptions(media), [media.camId, media.micId]);

  function logout() {
    localStorage.removeItem(TEACHER_KEY);
    localStorage.removeItem(TOKEN_KEY);
    forgetJournal();
    setTeacher(null);
    setToken(null);
    setLessonCodeReady(null);
    setDemo(null);
  }

  const [state, setState] = useState<LessonState>({ stage: 'waiting', timerEndsAt: null, participants: [] });
  const [clockSkew, setClockSkew] = useState(0); // server time − this computer's
  // The teacher shows video unless the lesson is without video for everyone
  const camAllowed = state.videoMode !== 'none';
  const [connected, setConnected] = useState(false);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [livekit, setLivekit] = useState<LivekitInfo | null>(null);
  // visit the groups unseen: remembered on this computer
  // «Говорить всем»: a room of its own where the students only listen (server: makeVoiceSpeakerToken)
  const [voice, setVoice] = useState<LivekitInfo | null>(null);
  const [voiceOn, setVoiceOn] = useState(false);
  const [camsInfo, setCamsInfo] = useState<CamsInfo | null>(null);
  const classCams = useClassCamsRoom(camsInfo);
  const [groupMode, setGroupMode] = useState<GroupMode>('board');
  const [callingRooms, setCallingRooms] = useState<Set<string>>(new Set());
  const callingNow = useRef(callingRooms); // for the bell: rings only for a new call
  callingNow.current = callingRooms;
  const roomNow = useRef<string | null>(null); // where the teacher is: asked in person there, no bell
  // the solo demo's calls of this stage, kept after the teacher answers: the hints show what to do in the room
  // the question of the room the teacher is in: kept after the call is answered (below)
  const askKept = useRef<{ room: string; ask: Say[] } | null>(null);
  const [calls, setCalls] = useState<Record<string, { note: string; who?: string; says?: Say[] }>>({});
  const [activity, setActivity] = useState<ClassActivity | null>(null); // who talks and writes at work, by student
  const slides = useTeacherSlides(lessonCode, lessonToken, logout);

  const journal = useJournal();
  const [journalOpen, setJournalOpen] = useState(false);
  const [classId, setClassIdState] = useState<string | null>(() => { if (STANDALONE) return null; try { return localStorage.getItem(CLASS_KEY); } catch { return null; } });
  function setClassId(id: string | null) {
    setClassIdState(id);
    if (STANDALONE) return; // every demo lesson starts with no journal chosen
    try { if (id) localStorage.setItem(CLASS_KEY, id); else localStorage.removeItem(CLASS_KEY); } catch { /* private mode */ }
  }
  const currentClass = journal.data?.classes.find(c => c.id === classId) ?? null;

  // The profile's name and photo, once it opens, replace what this browser had
  const journalProfile = journal.status === 'open' ? journal.data?.profile : undefined;
  useEffect(() => {
    if (journalProfile) adoptTeacherProfile(journalProfile);
  }, [journalProfile]);
  const [studentUuids, setStudentUuids] = useState<Record<string, string>>({});
  const [teacherNames, setTeacherNames] = useState<Record<string, string>>({});
  const [entry, setEntry] = useState<{ roomCode: string; joinCode: string; closed: boolean } | null>(null);

  // After a page reload there's a token but no key: the journal stays locked until asked for
  useEffect(() => {
    if (token && journal.status === 'loading') loadJournal(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Idle: the key leaves memory. Never during a lesson — the journal shows who is who there.
  const inLesson = !!lessonCode;
  useEffect(() => {
    if (inLesson) return;
    let last = Date.now();
    const touch = () => { last = Date.now(); };
    const events = ['pointerdown', 'keydown'] as const;
    events.forEach(e => window.addEventListener(e, touch));
    const timer = setInterval(() => { if (Date.now() - last > JOURNAL_IDLE_MS) lockJournal(); }, 30_000);
    return () => { events.forEach(e => window.removeEventListener(e, touch)); clearInterval(timer); };
  }, [inLesson]);

  // The class's saved seating goes to the server: who sits where, without names
  // (a locked journal says nothing: the server keeps the plan it has)
  const planJson = journal.status === 'open' ? JSON.stringify(currentClass ? seatPlanOf(currentClass) : { seats: {} }) : '';
  const [joins, setJoins] = useState(0); // the server is ready for the plan after each (re)join
  useEffect(() => {
    // with no lesson on, the plan would wait in the socket and meet the next lesson: here it'd let the next class in at once
    if (joins && planJson && (demo ? demo.solo : !STANDALONE)) socket.emit('seatPlan', JSON.parse(planJson));
  }, [joins, planJson, demo]);

  // The class remembers the code it came in by: next time the same code opens the lesson
  const roomCode = entry?.roomCode;
  const classIdNow = currentClass?.id;
  const lastCode = currentClass?.lastCode;
  useEffect(() => {
    if (demo || !joins || !roomCode || !classIdNow || lastCode === roomCode) return;
    updateJournal(d => ({ ...d, classes: d.classes.map(c => c.id === classIdNow ? { ...c, lastCode: roomCode } : c) }));
  }, [demo, joins, roomCode, classIdNow, lastCode]);

  // After the question the answers open by themselves; the teacher goes back to the slide from there
  const [mapOpen, setMapOpen] = useState(false);
  const [hintsGen, setHintsGen] = useState(0); // «Повторить этап»: the hints start over
  const [demoVoice, setDemoVoice] = useState(false); // the solo demo's «Говорить всем», in pairs
  // Before the lesson the teacher may look through it alone, in place of the seating
  const [previewTab, setPreviewTab] = useState(false);
  const [screenPick, setScreenPick] = useState(0);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (wasAsking.current && !slides.understood.asking) setMapOpen(true);
    wasAsking.current = slides.understood.asking;
  }, [slides.understood.asking]);
  useEffect(() => { setMapOpen(false); }, [slides.state.block, state.stage]);
  useEffect(() => { setDemoVoice(false); }, [state.stage]); // «Говорить всем» goes off with the stage
  const [callsStage, setCallsStage] = useState(state.stage);
  if (callsStage !== state.stage) { setCallsStage(state.stage); setCalls({}); }
  useEffect(() => { if (!Object.keys(slides.understood.marks).length && !slides.understood.asking) setMapOpen(false); }, [slides.understood]);

  const [endDialog, setEndDialog] = useState(false);
  const hands = useHands(lessonCode);
  const legs = useDemoLegs(demo?.solo ? livekit?.room ?? null : null); // Миша's pair: pale legs after the teacher's answer
  // the solo demo: once the lesson began the class stays where it sat (the bots' pairs go by it); the server keeps to it too
  const [begun, setBegun] = useState(false);
  useEffect(() => { if (state.stage !== 'waiting') setBegun(true); }, [state.stage]);
  const seatsLocked = !!demo?.solo && begun;
  const [demoReply, setDemoReply] = useState<{ room: string; text: string } | null>(null); // the solo demo: a group waits for an answer
  const [newTask, setNewTask] = useState<string | null>(null); // the kind of task being added
  const poll = usePoll(lessonCode);
  const [recordAsk, setRecordAsk] = useState(0);
  const recording = useRecording().recording;
  const [startWarning, setStartWarning] = useState(false);

  // The solo demo's class works on the sample lesson: the teacher opens it from a made-up file window (?fast: at once)
  const [lessonPick, setLessonPick] = useState(false);
  function openSample() {
    fetch(`${import.meta.env.BASE_URL}demo/parallelogram.colesson`)
      .then(res => res.ok ? res.blob() : Promise.reject(new Error('no sample lesson')))
      .then(blob => slides.open(new File([blob], 'parallelogram.colesson')))
      .catch(e => console.error('sample lesson not loaded:', e));
  }
  const soloLoaded = useRef<string | null>(null);
  useEffect(() => {
    if (!demo?.solo || FAST_BLOCK === null || !confirmed || !lessonCode || soloLoaded.current === lessonCode) return;
    soloLoaded.current = lessonCode;
    openSample();
  }, [demo, confirmed, lessonCode, slides]); // eslint-disable-line react-hooks/exhaustive-deps

  // the solo demo's class is in a journal made up in the page: once the teacher has chosen it, its seating seats the bots
  useEffect(() => {
    if (!demo?.solo) return;
    openJournalInMemory(SOLO_JOURNAL);
    setClassId(FAST_BLOCK === null ? null : SOLO_CLASS_ID);
  }, [demo?.solo]); // eslint-disable-line react-hooks/exhaustive-deps

  // testing (?fast=b9): once the class is in, the lesson starts right on that block
  const fastStarted = useRef(false);
  useEffect(() => {
    if (!demo?.solo || !FAST_BLOCK || fastStarted.current || state.stage !== 'waiting') return;
    const inClass = state.participants.filter(p => p.role === 'student').length;
    if (!slides.material?.blocks.some(b => b.id === FAST_BLOCK) || inClass < 8) return;
    fastStarted.current = true;
    socket.emit('block:start', { blockId: FAST_BLOCK });
  }, [demo, state.stage, state.participants, slides.material]);

  /** The demo is over, whoever or whatever ended it: on to the feedback form */
  function finishDemo(info?: { reason?: string | null }) {
    if (!demo) return;
    slides.forget();
    setDemoEnd({ token: demo.token, reason: info?.reason ?? null, solo: !!demo.solo });
    setDemo(null);
    setGroupMode('board');
    setLessonCodeReady(null);
  }

  function endLesson(chatMinutes: number) {
    setEndDialog(false);
    slides.forget();
    // wait for the server to finish before leaving; don't hang if it doesn't answer
    const leave = (info?: { reason?: string | null }) => {
      if (demo) { finishDemo(info); return; }
      setGroupMode('board');
      setLessonCodeReady(null);
    };
    const timer = setTimeout(leave, 3000);
    socket.emit('endLesson', { chatMinutes }, (info?: { reason?: string | null }) => { clearTimeout(timer); leave(info); });
  }

  useEffect(() => {
    if (!lessonCode) return;
    setLessonCode(lessonCode);
    setAuthToken(lessonToken ?? '');
    socket.connect();
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('lessonError', ({ error, minutesLeft }: { error: string; minutesLeft?: number }) => {
      if (demo && error === 'lesson ended') { finishDemo(); return; }
      if (demo) { setDemo(null); setDemoScreen('choice'); setLessonCodeReady(null); return; }
      if (error === 'unauthorized') {
        logout();
        return;
      }
      setLessonErrorState(
        error === 'video full' ? 'Сейчас нет мест для занятий с камерой. Можно начать новое занятие «Без видео»'
        : error === 'server full' ? 'Сейчас все места для занятий заняты, попробуйте через несколько минут'
        : error === 'too many attempts' ? 'Слишком много попыток — подождите минуту и попробуйте снова'
        : error === 'not open yet' ? 'Это занятие забронировано на другое время, вход ещё не открыт'
        : error === 'not your lesson' ? 'Это занятие ведёт другой учитель'
        : error === 'after lesson' ? `Урок окончен, ученики ещё общаются без вас — занятие закроется через ${minutesLeft ?? 'несколько'} мин`
        : error === 'too many open lessons' ? 'У вас уже 5 занятий, в которых сейчас есть участники. Завершите одно из них и выйдите из него'
        : 'Занятие не найдено — возможно, код устарел'
      );
      setLessonCodeReady(null);
    });
    socket.on('state', (s: LessonState) => {
      setState(s);
      if (s.now) setClockSkew(s.now - Date.now());
      setConfirmed(true);
    });
    socket.on('demoEnded', finishDemo);
    socket.on('activity', (a: ClassActivity) => setActivity({ ...a, skew: a.now - Date.now() }));
    socket.on('stageBeep', (kind: 'soon' | 'end') => playStageBeep(kind));
    socket.on('demoVoice', demoVoiceHeard);
    socket.on('seats', setSeats);
    socket.on('studentUuids', setStudentUuids);
    socket.on('studentNames', setTeacherNames);
    socket.on('entry', setEntry);
    socket.on('joined', () => setJoins(n => n + 1));
    socket.on('livekit', (info: LivekitInfo) => setLivekit(info));
    socket.on('teacherVoice', (info: LivekitInfo) => setVoice(info));
    socket.on('classCams', (info: CamsInfo) => setCamsInfo(info));
    socket.on('demoReply', ({ room, text }: { room: string; text: string | null }) => setDemoReply(text ? { room, text } : null));
    // a new stage or block: the calls from the one before are over
    socket.on('callsCleared', () => { setCallingRooms(new Set()); setCalls({}); setDemoReply(null); });
    socket.on('callTeacher', ({ room, calling, note, who, says, done }: { room: string; calling: boolean; note?: string; who?: string; says?: Say[]; done?: boolean }) => {
      // answered: the question by their tile goes too
      if (done) setCalls(prev => { const next = { ...prev }; delete next[room]; return next; });
      if (calling && !callingNow.current.has(room) && room !== roomNow.current) playCallBell();
      if (calling && note) setCalls(prev => ({ ...prev, [room]: { note, who, says } }));
      setCallingRooms(prev => {
        const next = new Set(prev);
        calling ? next.add(room) : next.delete(room);
        return next;
      });
    });
    return () => {
      stopRecording().catch(e => console.warn('recording stop:', e)); // leaving the lesson ends its recording
      socket.disconnect(); socket.off(); setConfirmed(false); setJoins(0); setCamsInfo(null); setVoice(null); setVoiceOn(false);
    };
  }, [lessonCode]);

  if (!lessonCode && demoEnd) {
    return <DemoFinished end={demoEnd} onAgain={() => {
      // testing (?fast=…): the main page is the main page — a reload of it stays there
      const u = new URL(location.href);
      if (u.searchParams.has('fast')) { u.searchParams.delete('fast'); u.searchParams.delete('teacher'); history.replaceState(null, '', u); }
      setDemoEnd(null); setDemoScreen('choice');
    }} />;
  }

  if (!lessonCode && demoScreen === 'choice') {
    return <DemoChoice onBack={() => setDemoScreen(null)} onBook={() => setDemoScreen('book')} onSolo={async teacher => {
      const started = await startSolo(teacher);
      if ('error' in started) return started.error;
      // a journal left from the lesson before would let the class in at once
      openJournalInMemory(SOLO_JOURNAL);
      setClassId(FAST_BLOCK === null ? null : SOLO_CLASS_ID);
      setDemo({ ...started, solo: true });
      setDemoScreen(null);
      setLessonCodeReady(started.code);
      return null;
    }} />;
  }

  if (!lessonCode && demoScreen === 'book') {
    return <BookingScreen initial={media} onBack={() => setDemoScreen('choice')} onStart={(d, p) => {
      setMedia(p);
      setDemo(d);
      setDemoScreen(null);
      setLessonCodeReady(d.code);
    }} />;
  }

  if (!lessonCode && (!teacher || !token)) {
    return <LoginForm onDemo={() => setDemoScreen('choice')} onLogin={(t, tok, wrapKey) => {
      localStorage.setItem(TEACHER_KEY, JSON.stringify(t));
      localStorage.setItem(TOKEN_KEY, tok);
      setTeacher(t);
      setToken(tok);
      loadJournal(tok, wrapKey);
    }} />;
  }

  if (!lessonCode) {
    return (<>
      <MediaSetup token={token!} initial={media} error={lessonError} onUnauthorized={logout}
        onJoin={(code, p) => { setMedia(p); setLessonErrorState(''); setLessonCodeReady(code); }}
        journalLabel={journalLabel(journal.status, currentClass?.name)} onJournal={() => setJournalOpen(true)} onLogout={logout}
        classCode={currentClass?.lastCode} profileLocked={journal.status === 'locked'} />
      {journalOpen && <JournalDialog email={teacher!.email} classId={classId} onClassId={setClassId} onClose={() => setJournalOpen(false)} />}
      <RecordingFinished />
    </>);
  }

  if (!confirmed) {
    return (
      <div style={formScreenStyle}>
        <p style={{ color: '#888' }}>Подключаемся к занятию…</p>
      </div>
    );
  }

  const students = state.participants.filter(p => p.role === 'student');
  // An added desk isn't a place in the class yet
  const unseated = students
    .filter(p => !seats.some(s => s.occupant === p.name && s.extra === undefined))
    .map(p => p.name);
  function startLesson() {
    if (demo?.solo && (!slides.material || !students.length)) return; // the lesson and the journal first: the hints say so
    const blocks = slides.material?.blocks;
    if (blocks?.length) socket.emit('block:start', { blockId: slides.state.block ?? blocks[0].id });
    // no lesson file: an explanation on a clean board, the rest is added as the lesson goes
    else socket.emit('block:add', { type: 'group', start: true });
  }
  const currentLabel = LESSON_STAGES.find(s => s.value === state.stage)?.label ?? 'Рассадка';
  // room names are "<lessonCode>:<base>" — check the base, not the full string
  const roomBase = livekit?.room.split(':')[1] ?? '';
  roomNow.current = livekit?.room ?? null;
  const inSmallRoom = roomBase.startsWith('pair-') || roomBase.startsWith('fours-') || roomBase.startsWith('individual-');
  const workStage = state.stage === 'individual' || state.stage === 'pairs' || state.stage === 'fours';
  // the solo demo: who called this room and what about — said by their tile at the board
  const roomOthers = demo?.solo ? students.filter(p => p.livekitRoom === livekit?.room).map(p => p.name) : [];
  const roomCall = demo?.solo && inSmallRoom && livekit ? calls[livekit.room] : undefined;
  const roomAskNow: Say[] | null = roomCall ? roomCall.says?.length ? roomCall.says : [{ who: roomBase.startsWith('individual-') ? roomBase.slice('individual-'.length) : roomCall.who && roomOthers.includes(roomCall.who) ? roomCall.who : roomOthers[0], text: roomCall.note }] : null;
  // the question stays by the board while the teacher is in that room, after the call is answered too
  if (roomAskNow && livekit) askKept.current = { room: livekit.room, ask: roomAskNow };
  else if (!inSmallRoom || askKept.current?.room !== livekit?.room) askKept.current = null;
  const roomAsk = roomAskNow ?? askKept.current?.ask ?? null;
  // speaking to all is for the work in rooms; at a student's board the teacher speaks to them alone
  const voiceAllowed = !!voice && !demo?.solo && (state.stage === 'individual' || state.stage === 'pairs' || state.stage === 'fours') && !inSmallRoom;
  if (voiceOn && !voiceAllowed) setVoiceOn(false);
  const canPreview = state.stage === 'waiting' && !!slides.material && !inSmallRoom;
  const preview = canPreview && previewTab;
  // a bell, or a newcomer on an added desk: worth a look at the seating
  const seatingNeedsYou = callingRooms.size > 0 || seats.some(s => s.extra !== undefined && !!s.occupant);
  const currentBlockTitle = state.stage === 'waiting' ? undefined : slides.material?.blocks.find(b => b.id === slides.state.block)?.title;

  // Who is who, seen only here: name in the lesson (what classmates see) → name in the journal
  const lessonStudents = students.map(p => ({
    name: teacherNames[p.name] ?? p.name, uuid: studentUuids[p.id] ?? null, seat: seats.find(s => s.occupant === p.name && s.extra === undefined)?.id ?? null,
  }));
  const journalStudentOf = (uuid: string | null) => uuid ? currentClass?.students.find(s => s.uuids.includes(uuid)) : undefined;
  const seatNames: SeatNames = {
    journalName: occupant => journalStudentOf(studentUuids[students.find(p => p.name === occupant)?.id ?? ''] ?? null)?.name,
    reservedFor: seatId => currentClass?.students.find(s => s.seat === seatId)?.name,
  };
  // One name per student for the teacher: as in the journal, or else the one they gave for the teacher
  const shownNames: Record<string, string> = { ...teacherNames };
  for (const p of students) {
    const inJournal = journalStudentOf(studentUuids[p.id] ?? null)?.name;
    if (inJournal) shownNames[p.name] = inJournal;
  }
  setRecordingNames(shownNames); // the recording names its sound files by them
  const waitingSeat = seats.length ? students.filter(p => !seats.some(s => s.occupant === p.name)).map(p => p.name) : [];
  const notInJournal = currentClass ? lessonStudents.filter(p => p.uuid && !journalStudentOf(p.uuid)).length : 0;

  const inner = (
    <div style={{ fontFamily: 'sans-serif', height: '100vh', display: 'flex', overflow: 'hidden' }}>

      {/* Left sidebar */}
      <div style={{
        width: 180, background: '#ece2d2', color: '#222', borderRight: '1px solid #d6c8b0', boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', padding: 12, gap: 6, flexShrink: 0, textAlign: 'center',
      }}>
        {!connected && <div data-testid="no-connection" style={{ fontSize: 12, color: '#e74c3c', marginBottom: 4 }}>● Нет связи</div>}

        {state.stage === 'waiting' && state.videoMode && state.videoMode !== 'all' && (
          <div data-testid="video-mode" style={{ fontSize: 11, color: '#b07800', marginTop: 2 }}>{VIDEO_MODE_LABELS[state.videoMode]}</div>
        )}

        {(state.stage === 'waiting' || !slides.local) && <div style={{ marginTop: GROUP_GAP - 8 }}><MaterialPanel slides={slides} /></div>}

        {(!demo || demo.solo) && state.stage === 'waiting' && <button data-testid="journal-open" onClick={() => setJournalOpen(true)} style={{
          marginTop: GROUP_GAP, padding: '6px', borderRadius: 6, border: '1px solid #c9b99c', cursor: 'pointer',
          background: '#fff', color: journal.status === 'locked' ? '#b07800' : '#222', fontSize: 12, textAlign: 'center',
        }}>
          {journalLabel(journal.status, currentClass?.name)}{notInJournal > 0 && <><br />новых: {notInJournal}</>}
        </button>}
        {demo && !demo.solo && state.stage === 'waiting' && (
          <DemoOff style={{ marginTop: GROUP_GAP }} note="Журнал класса: кто пришёл, кого нет, а рассадка и число мест запоминаются до следующего урока.">
            <button tabIndex={-1} style={{ width: '100%', padding: '6px', borderRadius: 6, border: '1px solid #c9b99c', background: '#fff', color: '#222', fontSize: 12 }}>Журнал класса</button>
          </DemoOff>
        )}
        {journalOpen && (teacher && !demo || demo?.solo) && <JournalDialog email={teacher?.email ?? ''} classId={classId} onClassId={setClassId} inMemory={!!demo?.solo}
          lesson={{ students: lessonStudents, capacity: seats.filter(s => s.extra === undefined).length }} onClose={() => setJournalOpen(false)} />}

        {state.stage === 'waiting' && (
          <>
            <div style={{ fontSize: 11, color: '#222', marginTop: 2 }}>Мест в классе</div>
            <CapacityInput key={seats.filter(s => s.extra === undefined).length} min={demo?.solo ? 8 : 4} initial={seats.filter(s => s.extra === undefined).length || currentClass?.capacity || 16} onSet={n => {
              if (!Number.isInteger(n) || n < 0) return;
              socket.emit('setCapacity', n);
              // the class keeps its number of seats for next time
              const id = currentClass?.id;
              if (id && n > 0 && !demo && journal.status === 'open') {
                updateJournal(d => ({ ...d, classes: d.classes.map(c => c.id === id ? { ...c, capacity: Math.min(n, 32) } : c) }));
              }
            }} />
          </>
        )}

        {state.stage === 'waiting' && !slides.state.block && (
          <button data-testid="desks-toggle" onClick={() => socket.emit('desks:set', { on: !state.atDesks })}
            title={state.atDesks ? 'Все вернутся в класс и услышат вас' : 'Кто уже сел, пообщается за своим столом до начала урока'}
            style={{
              marginTop: 8, padding: '8px 6px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 13, textAlign: 'center',
              background: '#4a90e2', color: '#fff',
            }}>
            {state.atDesks ? 'Собрать в класс' : 'Отпустить за столы'}
          </button>
        )}

        {state.stage !== 'waiting' && (
          <>
            {/* as high as the top bar: the plan starts level with the bar's lower edge */}
            <div style={{ fontSize: 22, fontWeight: 'bold', color: '#222', height: 62, marginTop: -12, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>План урока</div>
            <LessonPlan slides={slides} stage={state.stage} off={demo?.solo ? soloBlockOff : undefined} />
            <button onClick={() => socket.emit('setStage', 'waiting')} style={backToSeats}>← Рассадка</button>
          </>
        )}

        {livekit && !demo?.solo && !livekit.quiet && <div style={{ marginTop: state.stage === 'waiting' ? GROUP_GAP - 8 : 0 }}><SidebarMediaToggles prefs={media} onChange={setMedia} camAllowed={camAllowed} /></div>}
        {livekit && demo?.solo && (
          <DemoOff style={{ marginTop: state.stage === 'waiting' ? GROUP_GAP - 8 : 0 }} note="Ваши микрофон и камера: класс слышит и видит вас, а в группах — только те, к кому вы подошли.">
            <SidebarMediaToggles prefs={media} onChange={() => {}} camAllowed={camAllowed} />
          </DemoOff>
        )}
        {/* pairs: the task is told to all at once first — the button looks and toggles as the real one (no sound in the demo) */}
        {demo?.solo && !inSmallRoom && state.stage === 'pairs' && (
          <button data-testid="voice-all" onClick={() => setDemoVoice(v => !v)}
            style={{
              marginTop: 8, padding: '8px 6px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 'bold', textAlign: 'center',
              border: demoVoice ? 'none' : '1px solid #4a90e2', background: demoVoice ? '#e67e22' : '#fff', color: demoVoice ? '#fff' : '#2a6bb8',
              animation: demoVoice ? 'pairPulse 1.6s infinite' : 'none',
            }}>
            {demoVoice ? '🔊 Вас слышат все · выключить' : '🔊 Говорить всем'}
          </button>
        )}
        {demo?.solo && !inSmallRoom && (state.stage === 'individual' || state.stage === 'fours') && (
          <DemoOff style={{ marginTop: 8 }} note="Сказать что-то сразу всем группам — задание или сколько осталось времени, — не заходя к каждой.">
            <button tabIndex={-1} style={{ width: '100%', padding: '8px 6px', borderRadius: 6, fontSize: 12, fontWeight: 'bold', border: '1px solid #4a90e2', background: '#fff', color: '#2a6bb8' }}>🔊 Говорить всем</button>
          </DemoOff>
        )}
        {voiceAllowed && (
          <button data-testid="voice-all" onClick={() => setVoiceOn(v => !v)}
            title={voiceOn ? 'Ученики во всех комнатах слышат вас. Нажмите, чтобы выключить' : 'Скажите что-то всему классу: задание, сколько осталось времени'}
            style={{
              marginTop: 8, padding: '8px 6px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 'bold', textAlign: 'center',
              border: voiceOn ? 'none' : '1px solid #4a90e2', background: voiceOn ? '#e67e22' : '#fff', color: voiceOn ? '#fff' : '#2a6bb8',
              animation: voiceOn ? 'pairPulse 1.6s infinite' : 'none',
            }}>
            {voiceOn ? '🔊 Вас слышат все · выключить' : '🔊 Говорить всем'}
          </button>
        )}

        {livekit && !demo?.solo && (
          <button
            onClick={() => socket.emit('mute', { target: 'all' })}
            style={{
              marginTop: 8, padding: '8px 6px', borderRadius: 6, border: 'none',
              cursor: 'pointer', background: '#e74c3c', color: '#fff',
              fontWeight: 'bold', fontSize: 12, textAlign: 'center',
            }}
          >
            🔇 Заглушить всех
          </button>
        )}

        {livekit && demo?.solo && (
          <DemoOff style={{ marginTop: 8 }} note="Выключить микрофоны всем ученикам одним нажатием, если в классе шумно.">
            <button tabIndex={-1} style={{ width: '100%', padding: '8px 6px', borderRadius: 6, border: 'none', background: '#e74c3c', color: '#fff', fontWeight: 'bold', fontSize: 12 }}>🔇 Заглушить всех</button>
          </DemoOff>
        )}

        {state.stage === 'waiting' && (
          <button
            data-hint="start-lesson"
            onClick={() => { if (unseated.length || !slides.material && !demo?.solo) setStartWarning(true); else startLesson(); }}
            style={{
              marginTop: GROUP_GAP, padding: '10px 6px', borderRadius: 6, border: 'none',
              cursor: 'pointer', background: '#2ecc71', color: '#fff',
              fontWeight: 'bold', fontSize: 13, textAlign: 'center',
            }}
          >
            {slides.state.block ? 'Продолжить урок' : 'Начать урок'}
          </button>
        )}

        <div style={{ marginTop: 'auto' }} />
        {demo?.solo && slides.state.block && state.stage !== 'waiting' && (
          <button data-testid="demo-repeat" onClick={() => {
            setDemoVoice(false);
            // the hints start over once the stage is back as given: with the old state they'd count ☝ as learnt
            socket.emit('demo:repeat', () => { forgetHints(lessonCode); setHintsGen(g => g + 1); });
          }} style={{
            marginBottom: 14, padding: '8px 10px', borderRadius: 8, border: '1px solid #ccc', background: '#fff',
            color: '#222', fontSize: 13, cursor: 'pointer',
          }}>↻ Повторить этап</button>
        )}
        <div data-testid="join-code-box" style={{ marginBottom: 4 }}>
          <div style={{ fontSize: 11, color: '#222' }}>Код занятия</div>
          <div style={{ fontSize: 20, fontWeight: 'bold', letterSpacing: 2, color: '#222' }}>
            {entry?.joinCode ?? (lessonCode || '…')}
          </div>
        </div>
        <div style={{ fontSize: 12, color: '#222' }}>
          {students.length} учеников
        </div>
        <button
          data-hint="end-lesson"
          onClick={() => setEndDialog(true)}
          style={{
            marginTop: 6, padding: '6px 6px', borderRadius: 6, border: '1px solid #c9b99c',
            cursor: 'pointer', background: '#fff', color: '#555', fontSize: 11, textAlign: 'center',
          }}
        >
          Завершить урок
        </button>
        {startWarning && <StartLessonDialog
          names={unseated.map(n => shownNames[n] ?? n)}
          noLesson={!slides.material}
          onStart={() => { setStartWarning(false); startLesson(); }}
          onCancel={() => setStartWarning(false)}
        />}
        {endDialog && <EndLessonDialog noChat={!!demo && !demo.solo} onEnd={m => endLesson(demo?.solo ? 0 : m)} onCancel={() => setEndDialog(false)} />}
      </div>

      {/* Main area */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {state.demo && <DemoBanner times={state.demo} clockSkew={clockSkew} />}
        <div data-testid="top-bar" style={{ padding: '8px 16px', background: '#ece2d2', borderBottom: '1px solid #e0d4c0', fontSize: 14, color: '#555', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <LessonMenu slides={slides} entry={!demo && entry ? entry : null} recording={recording} onRecord={demo ? null : () => setRecordAsk(n => n + 1)}
            onDemoOpen={() => setLessonPick(true)}
            demoNote={demo?.solo ? 'На настоящем уроке здесь закрывают вход, когда все пришли, меняют код и записывают урок.' : undefined} />
          {demo?.solo && state.stage === 'waiting' && !slides.state.block
            ? <DemoOff note="Задание можно добавить и заранее. В демо — после начала урока."><TaskMenu onPick={setNewTask} /></DemoOff>
            : <TaskMenu onPick={setNewTask} only={demo?.solo ? 'poll' : undefined} />}
          {/* right after the menus, so it stays put whatever the stage's title is */}
          {state.stage !== 'waiting' && <StageTimer endsAt={state.timerEndsAt} timer={state.timer} clockSkew={clockSkew} />}
          <div style={{ width: 1, alignSelf: 'stretch', background: '#d6c8b0', margin: '0 6px' }} />
          {canPreview
            ? <div role="tablist" style={{ display: 'flex', gap: 4 }}>
                <button role="tab" data-testid="tab-seating" aria-selected={!preview} onClick={() => setPreviewTab(false)} style={tabStyle(!preview)}>
                  Рассадка{seatingNeedsYou && <span data-testid="seating-attention" title="На рассадке что-то ждёт вас" style={{ color: '#e74c3c', marginLeft: 4 }}>●</span>}
                </button>
                <button role="tab" data-testid="tab-preview" aria-selected={preview} onClick={() => setPreviewTab(true)} style={tabStyle(preview)}>Просмотр урока</button>
              </div>
            : <span data-testid="stage-title">{currentBlockTitle ?? currentLabel}</span>}
          {state.stage === 'group' && demo?.solo && (
            <DemoOff style={{ marginLeft: 8 }} note="Показать классу вместо слайдов свой экран: сайт, видео, другую программу.">
              <div style={{ display: 'flex', gap: 4 }}>
                {(['board', 'screen'] as GroupMode[]).map(m => (
                  <button key={m} tabIndex={-1} style={{ padding: '4px 10px', borderRadius: 4, border: 'none', fontSize: 12, background: m === 'board' ? '#4a90e2' : '#e0e0e0', color: m === 'board' ? '#fff' : '#555', fontWeight: m === 'board' ? 'bold' : 'normal' }}>
                    {GROUP_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            </DemoOff>
          )}
          {state.stage === 'group' && livekit && !demo?.solo && !poll && (
            <div style={{ display: 'flex', gap: 4, marginLeft: 8 }}>
              {(['board', 'screen'] as GroupMode[]).map(m => (
                <button key={m} onClick={() => { setGroupMode(m); setMapOpen(false); }} style={{
                  padding: '4px 10px', borderRadius: 4, border: 'none', cursor: 'pointer', fontSize: 12,
                  background: groupMode === m ? '#4a90e2' : '#e0e0e0',
                  color: groupMode === m ? '#fff' : '#555',
                  fontWeight: groupMode === m ? 'bold' : 'normal',
                }}>
                  {GROUP_MODE_LABELS[m]}
                </button>
              ))}
              {groupMode === 'screen' && <button data-testid="screen-change" onClick={() => setScreenPick(n => n + 1)} style={{
                padding: '4px 10px', borderRadius: 4, border: 'none', cursor: 'pointer', fontSize: 12, background: '#e0e0e0', color: '#555',
              }}>Сменить экран</button>}
            </div>
          )}
          {lessonCode && !demo && <div style={{ marginLeft: 'auto' }}>
            <RecordButton title={currentClass?.name ?? ''} code={lessonCode} clockSkew={clockSkew} ask={recordAsk} />
            <RecordingFinished />
          </div>}
        </div>
        {lessonPick && <SampleLessonDialog onOpen={() => { setLessonPick(false); openSample(); }} onClose={() => setLessonPick(false)} />}
        {newTask && (newTask === 'poll'
          ? <NewPollDialog running={state.stage !== 'waiting'} onClose={() => setNewTask(null)} draft={demo?.solo ? SOLO_POLL : undefined} />
          : <NewTaskDialog type={newTask} running={state.stage !== 'waiting'} onClose={() => setNewTask(null)} />)}
        {livekit && state.stage === 'group' && <ScreenShareSync active={groupMode === 'screen' && !poll} pick={screenPick} onCancel={() => setGroupMode('board')} />}
        <div style={{ flex: 1, overflow: 'hidden' }}>
          {preview ? <LessonPreview slides={slides} /> : inSmallRoom
            ? <TeacherPairContent onLeave={() => socket.emit('leavePair')} others={roomOthers} sheet={<ExplainBoard key={livekit?.room} room={livekit?.room} slides={slides} readOnly={livekit?.quiet} />}
              quiet={livekit?.quiet} onReveal={() => socket.emit('revealSelf')}
              task={state.stage === 'group' ? undefined : (slides.material ?? slides.local)?.blocks.find(b => b.id === slides.state.block)?.task}
              ask={roomAsk} roomKey={livekit?.room} legs={legs}
              elsewhere={[...callingRooms].filter(r => r !== livekit?.room).map(r => ({ room: r, names: students.filter(p => p.livekitRoom === r).map(p => p.name) }))}
              onGo={room => socket.emit('joinPair', { room })}
              reply={demoReply && demoReply.room === livekit?.room ? { text: demoReply.text, onAnswer: ready => { socket.emit('demoReply', { room: demoReply.room, ready }); setDemoReply(null); } } : null} />
            : <StudentGrid slides={slides} seatsLocked={seatsLocked} activity={activity} students={students} stage={state.stage} atDesks={state.atDesks} seats={seats} hasLivekit={!!livekit} groupMode={groupMode} callingRooms={callingRooms} onJoinPair={(room, toTalk) => { socket.emit('joinPair', {
                room,
                // a group at work isn't disturbed: the teacher comes in unseen and unheard unless called
                // (the bell) or asked to talk; «Войти открыто» in the room when it's needed
                quiet: workStage && !toTalk && !callingRooms.has(room),
              }); }} onMute={name => socket.emit('mute', { target: name })} lessonCode={entry?.roomCode ?? lessonCode}
                slidesView={<ExplainBoard slides={slides} />} names={seatNames} marks={slides.understood.marks} mapOpen={mapOpen} waiting={waitingSeat} poll={poll} />
          }
        </div>
      </div>

      {demo?.solo && <DemoVoice stage={state.stage} room={inSmallRoom ? livekit?.room ?? null : 'class'} />}
      <HighFive room={inSmallRoom ? livekit?.room ?? null : null} />
      {demo?.solo && lessonCode && <DemoHints key={hintsGen} voiceAll={demoVoice} lesson={lessonCode} stage={state.stage} seats={seats} students={students.map(p => p.name)} waiting={waitingSeat}
        previewOpen={preview} slides={slides} mapOpen={mapOpen} calling={callingRooms} calls={calls} room={inSmallRoom ? livekit?.room ?? null : null}
        quiet={!!(inSmallRoom && livekit?.quiet)} activity={activity} poll={poll} newTask={newTask} lessonPick={lessonPick} journalChosen={!!currentClass} atDesks={!!state.atDesks} journalOpen={journalOpen} endOpen={endDialog} hands={hands} replyWaits={!!demoReply && demoReply.room === livekit?.room} legs={!!legs} />}
      {/* at a group's board the task is over the board already: the notes would only take room there */}
      {((demo?.solo && !preview) || (state.stage !== 'waiting' && !inSmallRoom)) && (
        <div data-testid="right-panel" style={{
          width: 'min(270px, 26vw)', flexShrink: 0, padding: 14, boxSizing: 'border-box', borderLeft: '1px solid #e5e5e5',
          background: '#fbf7f0', display: 'flex', flexDirection: 'column', gap: 12, overflow: 'hidden',
        }}>
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {demo?.solo && <SoloGuide stage={state.stage === 'waiting' && !(slides.local && currentClass) ? 'setup' : state.stage} />}
            {state.stage !== 'waiting' && <BlockNotes slides={slides} />}
          </div>
          {state.stage === 'group' && <HandsPanel hands={hands} />}
          {state.stage !== 'waiting' && !poll && (
            <UnderstoodPanel understood={slides.understood} canAsk={state.stage === 'group'} askReady={!demo?.solo || onLastSlide(slides)} askLocked={!!demo?.solo && soloPollDue(slides.state.block, slides.material?.blocks ?? slides.local?.blocks ?? [])} mapOpen={mapOpen} onToggleMap={() => setMapOpen(o => !o)} />
          )}
        </div>
      )}
    </div>
  );

  // kept outside the lesson screen: that one is built anew in every room
  const voiceLink = voice && !demo?.solo && (
    <LiveKitRoom key={voice.token} serverUrl={voice.url} token={voice.token} connect={true} audio={false} video={false}
      options={roomOptions} style={{ display: 'none' }}>
      <VoiceMic on={voiceOn} />
    </LiveKitRoom>
  );

  if (!livekit) return <AvatarProvider participants={state.participants}><StudentNames.Provider value={shownNames}><ClassCams.Provider value={classCams}>{inner}{voiceLink}</ClassCams.Provider></StudentNames.Provider></AvatarProvider>;

  return (<AvatarProvider participants={state.participants}><StudentNames.Provider value={shownNames}><ClassCams.Provider value={classCams}>
    <LiveKitRoom
      key={`${livekit.room}${livekit.quiet ? '#quiet' : ''}`}
      serverUrl={livekit.url}
      token={livekit.token}
      connect={!STANDALONE} // the standalone demo's server is in the page: no LiveKit there, and nothing to hear
      video={media.camOn && camAllowed && !livekit.quiet}
      audio={media.micOn && !demo?.solo && !livekit.quiet}
      options={roomOptions}
      style={{ display: 'contents' }}
    >
      <RoomAudioRenderer />
      <LocalMediaSync camOn={media.camOn && camAllowed && !livekit.quiet} micOn={media.micOn && !demo?.solo && !livekit.quiet} />
      {inner}
    </LiveKitRoom>
    {voiceLink}
    {(state.stage === 'individual' || state.stage === 'pairs' || state.stage === 'fours') && <BoardsKeeper key={state.stage} slides={slides} />}
  </ClassCams.Provider></StudentNames.Provider></AvatarProvider>);
}
