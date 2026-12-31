import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  Search,
  Funnel,
  Pause,
  Play,
  RefreshCw,
  CircleCheck,
  CircleAlert,
  X,
  Presentation,
} from 'lucide-react';
import { catalog, search, activity, target } from './workspace.mjs';
import { Tabs } from './Preferences';
import { Mark } from './Mark';

export type FileItem = {
  id: string;
  name: string;
  course: string;
  module: string;
  size: string;
  when: string;
};
export type Entry = {
  id: string;
  label: string;
  day: string;
  status: string;
  fileId: string | null;
  when: string;
  steps: readonly string[];
  duration: string;
  source: string;
};
type Selection = { selected: string | null; choose: (id: string | null) => void };
const all: readonly FileItem[] = catalog;
const courses = [...new Set(all.map((f) => f.course))];
const extension = (item: FileItem) => item.name.split('.').pop()!.toLowerCase();

export function Library({ selected, choose }: Selection) {
  const [query, setQuery] = useState('');
  const [ext, filter] = useState('');
  const [open, expand] = useState(
    () => new Set([...courses.slice(0, 2), all.find((f) => f.id === selected)?.course]),
  );
  const matches: readonly FileItem[] = search(query, ext);
  function update(q: string, x: string) {
    setQuery(q);
    filter(x);
    const found: readonly FileItem[] = search(q, x);
    expand(new Set(found.map((f) => f.course)));
    if (!found.some((f) => f.id === selected)) choose(null);
  }
  return (
    <>
      <div className="find">
        <label>
          <Search />
          <input
            type="search"
            aria-label="Search cached files"
            placeholder="Search cached files"
            value={query}
            onChange={(e) => update(e.target.value, ext)}
          />
        </label>
        <label title={ext || 'All file types'} className={ext ? 'filtered' : ''}>
          <Funnel />
          <select
            aria-label="Filter file type"
            value={ext}
            onChange={(e) => update(query, e.target.value)}
          >
            <option value="">All file types</option>
            {[...new Set(all.map(extension))].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row headings">
        Name<span>Size</span>
      </div>
      {!matches.length && <p role="status">No matching files</p>}
      {courses.map((course) => {
        const group = matches.filter((f) => f.course === course);
        if (!group.length) return null;
        const active = open.has(course);
        return (
          <div key={course}>
            <button
              className="folder"
              aria-expanded={active}
              onClick={() => {
                const next = new Set(open);
                if (active) {
                  next.delete(course);
                  if (group.some((f) => f.id === selected)) choose(null);
                } else next.add(course);
                expand(next);
              }}
            >
              {active ? <ChevronDown /> : <ChevronRight />}
              <Folder />
              {course}
            </button>
            {active &&
              group.map((f) => (
                <button
                  id={f.id}
                  className="row item child"
                  key={f.id}
                  aria-pressed={selected === f.id}
                  onClick={() => choose(f.id)}
                >
                  <Mark item={f} />
                  {f.name}
                  <span>{f.size}</span>
                </button>
              ))}
          </div>
        );
      })}
    </>
  );
}

export function Timeline({
  selected,
  choose,
  paused,
  toggle,
  pauseDisabled,
  retrievalStatus,
  time,
}: Selection & {
  paused: boolean;
  toggle: () => void;
  pauseDisabled: boolean;
  retrievalStatus?: string;
  time: string;
}) {
  const [filter, set] = useState('All');
  const visible: readonly Entry[] = activity(filter);
  return (
    <>
      <header>
        <h1>Activity</h1>
        {retrievalStatus ? (
          <span role="status">{retrievalStatus}</span>
        ) : (
          <button className="outline" onClick={toggle} disabled={pauseDisabled}>
            {paused ? <Play /> : <Pause />}
            {paused ? 'Resume' : 'Pause'} retrieval
          </button>
        )}
      </header>
      <Tabs
        labels={['All', 'In progress', 'Completed', 'Failed']}
        value={filter}
        change={(s) => {
          set(s);
          if (!activity(s).some((e: Entry) => e.id === selected)) choose(null);
        }}
      />
      {[...new Set(visible.map((e) => e.day))].map((day) => (
        <div key={day} className="day">
          <h3>{day}</h3>
          {visible
            .filter((e) => e.day === day)
            .map((e) => {
              const file = target(e.id);
              const fetching = e.status === 'In progress';
              return (
                <button
                  id={e.id}
                  className="item row"
                  key={e.id}
                  aria-pressed={selected === e.id}
                  onClick={() => choose(e.id)}
                >
                  {file ? (
                    <Mark item={file} />
                  ) : fetching ? (
                    <Presentation className="slides" />
                  ) : e.status === 'Failed' ? (
                    <CircleAlert className="pdf" />
                  ) : (
                    <RefreshCw className="sync" />
                  )}
                  {fetching ? e.label.replace(' 62%', '') : e.label}
                  <span>
                    {fetching
                      ? paused
                        ? 'Paused'
                        : '62%'
                      : e.label.startsWith('Synced')
                        ? time
                        : file?.when || e.when}
                  </span>
                  {fetching && <progress aria-label="Retrieval" value={62} max={100} />}
                </button>
              );
            })}
        </div>
      ))}
    </>
  );
}

export function EventDetails({
  entry,
  close,
  paused,
}: {
  entry: Entry;
  close: () => void;
  paused: boolean;
}) {
  const file = target(entry.id);
  return (
    <aside aria-label="Event details">
      <header>
        <h2>Event details</h2>
        <button aria-label="Close details" onClick={close}>
          <X />
        </button>
      </header>
      <section key={entry.id}>
        <div className="file">
          {file && <Mark item={file} />}
          <div>
            <strong>{file?.name || entry.label}</strong>
            <div>
              {file?.course || (paused && entry.status === 'In progress' ? 'Paused' : entry.status)}
            </div>
          </div>
        </div>
        <div className="steps">
          {entry.steps.map((step) => (
            <div key={step}>
              {entry.status === 'Completed' ? (
                <CircleCheck />
              ) : entry.status === 'Failed' ? (
                <CircleAlert />
              ) : (
                <RefreshCw />
              )}
              {step}
            </div>
          ))}
        </div>
        <dl>
          <dt>Duration</dt>
          <dd>{entry.duration}</dd>
          <dt>Source</dt>
          <dd>{entry.source}</dd>
          {file && (
            <>
              <dt>File size</dt>
              <dd>{file.size}</dd>
            </>
          )}
        </dl>
      </section>
    </aside>
  );
}

export function Preview({ item }: { item: FileItem }) {
  const [page, set] = useState(1);
  if (!['pdf', 'pptx'].includes(extension(item))) return null;
  const layers = ['Application', 'Transport', 'Network', 'Link', 'Physical'];
  return (
    <button
      className="preview"
      aria-label="Next preview page"
      onClick={() => set(page === 1 ? 2 : 1)}
    >
      <b>
        {item.id === 'pdf' ? 'Network layers' : item.name} · {page}/2
      </b>
      {item.id === 'pdf' && page === 1 ? (
        <div className="diagram">
          <ul>
            <li>Layered model for network communication</li>
            <li>Each layer provides services to the layer above</li>
            <li>Data is encapsulated and decapsulated across layers</li>
          </ul>
          {[0, 1].map((i) => (
            <div key={i}>
              {layers.map((l) => (
                <div key={l}>{l}</div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="sample">
          {item.course}
          <br />
          {item.module} · Sample {extension(item) === 'pdf' ? 'page' : 'slide'} {page}
        </div>
      )}
    </button>
  );
}
