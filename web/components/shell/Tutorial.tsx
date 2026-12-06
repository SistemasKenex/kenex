'use client';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Modal } from '@/components/ui';
import { useAsync } from '@/lib/hooks';
import { SUPABASE_CONFIGURED, SUPABASE_URL } from '@/lib/env';
import { supabase } from '@/lib/supabase/client';
import type { RouteKey } from '@/lib/nav';

/** One chapter of a module's tutorial (table tutorial_videos, migration 0439). */
interface TutorialVideo {
  id: string;
  position: number;
  title: string;
  description: string | null;
  file_path: string;
  poster_path: string | null;
  duration_s: number | null;
  updated_at: string;
}

async function fetchTutorials(module: RouteKey): Promise<TutorialVideo[]> {
  if (!SUPABASE_CONFIGURED) return [];
  const { data, error } = await supabase()
    .from('tutorial_videos')
    .select('id, position, title, description, file_path, poster_path, duration_s, updated_at')
    .eq('module', module)
    .order('position');
  if (error) throw new Error(error.message);
  return data ?? [];
}

// Public bucket `tutorials`: the videos only show demo data. `v` busts the cache after a re-recording.
const fileUrl = (p: string, v: string) => `${SUPABASE_URL}/storage/v1/object/public/tutorials/${p}?v=${encodeURIComponent(v)}`;
const dur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '');

/** "Ver tutorial" in the top bar: only appears when the module has at least one recorded chapter. */
export function TutorialButton({ module, title }: { module: RouteKey; title: string }) {
  const list = useAsync(() => fetchTutorials(module), [module]);
  const [open, setOpen] = useState(false);
  const videos = list.data ?? [];
  if (!videos.length) return null;
  return (
    <>
      <button className="btn sm tutbtn" onClick={() => setOpen(true)} title={`Ver tutorial de ${title}`} aria-label={`Ver tutorial de ${title}`}>
        <Icon name="play" />
        <span className="long">Ver tutorial</span>
      </button>
      {open ? <TutorialModal title={title} videos={videos} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function TutorialModal({ title, videos, onClose }: { title: string; videos: TutorialVideo[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  const ref = useRef<HTMLVideoElement>(null);
  const v = videos[i];
  useEffect(() => {
    ref.current?.play().catch(() => {
      /* autoplay may be blocked: the controls stay available */
    });
  }, [i]);
  return (
    <Modal title={`Tutorial · ${title}`} onClose={onClose} width={1040}>
      <div className="tut">
        <div className="tut-player">
          <video
            key={v.id}
            ref={ref}
            src={fileUrl(v.file_path, v.updated_at)}
            poster={v.poster_path ? fileUrl(v.poster_path, v.updated_at) : undefined}
            controls
            playsInline
            preload="metadata"
            onEnded={() => i < videos.length - 1 && setI(i + 1)}
          />
          <div className="tut-now">
            <b>
              {videos.length > 1 ? `${i + 1}. ` : ''}
              {v.title}
            </b>
            {v.description ? <span>{v.description}</span> : null}
          </div>
        </div>
        {videos.length > 1 ? (
          <ol className="tut-list" aria-label="Capítulos">
            {videos.map((x, k) => (
              <li key={x.id}>
                <button className={k === i ? 'on' : ''} aria-current={k === i ? 'true' : undefined} onClick={() => setI(k)}>
                  <span className="n">{k === i ? <Icon name="play" /> : k + 1}</span>
                  <span className="t">{x.title}</span>
                  <span className="d">{dur(x.duration_s)}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </Modal>
  );
}
