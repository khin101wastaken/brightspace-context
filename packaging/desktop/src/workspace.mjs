const item = (id, name, course, module, size, when) =>
  Object.freeze({ id, name, course, module, size, when });

const event = (id, label, day, status, fileId, when, steps, duration, source) =>
  Object.freeze({
    id,
    label,
    day,
    status,
    fileId,
    when,
    steps: Object.freeze(steps),
    duration,
    source,
  });

const extensionOf = (name) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
};

export const catalog = Object.freeze([
  item('pdf', 'Lecture 4.pdf', 'Computer Networks', 'Week 4', '2.4 MB', '1 hr ago'),
  item('slides', 'Week 6.pptx', 'Computer Networks', 'Week 6', '8.1 MB', 'Yesterday'),
  item('doc', 'Reading list.docx', 'Computer Networks', 'Module 1: Overview', '86 KB', 'Yesterday'),
  item('lab', 'Lab 3.ipynb', 'Data Science', 'Module 3: Feature Engineering', '234 KB', '24 min ago'),
  item('csv', 'Sample data.csv', 'Data Science', 'Module 3: Feature Engineering', '1.2 MB', 'Mon, 3:40 PM'),
  item('dh-bauhaus', 'Bauhaus manifesto notes.pdf', 'Design History', 'Module 2: Modernism', '1.8 MB', 'Mon, 11:20 AM'),
  item('dh-swiss-grid', 'Swiss grid poster.pptx', 'Design History', 'Module 3: Typography', '6.4 MB', 'Mon, 9:15 AM'),
  item('dh-timeline', 'Industrial design timeline.xlsx', 'Design History', 'Module 1: Foundations', '412 KB', 'Last week'),
  item('dh-essays', 'Midcentury seating essay.docx', 'Design History', 'Module 4: Furniture', '148 KB', 'Last week'),
  item('dh-refs', 'Archive citations.md', 'Design History', 'Module 5: Research', '28 KB', 'Last week'),
  item('dh-sketch', 'Type specimen study.png', 'Design History', 'Module 3: Typography', '3.1 MB', 'Oct 18'),
  item('psy-memory', 'Working memory lecture.pdf', 'Psychology', 'Module 2: Cognition', '2.9 MB', 'Today, 8:15 AM'),
  item('psy-sleep', 'Sleep stages deck.pptx', 'Psychology', 'Module 4: Neuroscience', '5.7 MB', 'Yesterday, 11:05 AM'),
  item('psy-survey', 'Attention study data.csv', 'Psychology', 'Module 5: Methods', '890 KB', 'Mon, 5:12 PM'),
  item('psy-irb', 'Ethics checklist.docx', 'Psychology', 'Module 1: Research Design', '94 KB', 'Mon, 10:02 AM'),
  item('psy-anova', 'SPSS lab walkthrough.pdf', 'Psychology', 'Module 5: Methods', '1.5 MB', 'Last week'),
  item('psy-notes', 'Behaviorism summary.md', 'Psychology', 'Module 3: Learning', '42 KB', 'Last week'),
  item('psy-glossary', 'Key terms sheet.txt', 'Psychology', 'Module 1: Research Design', '19 KB', 'Oct 14'),
  item('calc-series', 'Taylor series notes.pdf', 'Calculus', 'Module 6: Series', '1.6 MB', 'Yesterday, 6:30 PM'),
  item('calc-pset4', 'Problem set 4.pdf', 'Calculus', 'Module 4: Integration', '742 KB', 'Yesterday, 1:45 PM'),
  item('calc-riemann', 'Riemann sums lab.ipynb', 'Calculus', 'Module 3: Definite Integrals', '318 KB', 'Mon, 2:08 PM'),
  item('calc-formula', 'Derivative rules.docx', 'Calculus', 'Module 2: Differentiation', '112 KB', 'Last week'),
  item('calc-polar', 'Polar curves plot.png', 'Calculus', 'Module 5: Parametric Forms', '2.2 MB', 'Oct 20'),
  item('calc-review', 'Midterm review deck.pptx', 'Calculus', 'Module 4: Integration', '4.8 MB', 'Oct 12'),
]);

export const events = Object.freeze([
  event(
    'fetch-week-7',
    'Fetching Week 7.pptx 62%',
    'Today',
    'In progress',
    null,
    'Just now',
    ['Requested from course drive', 'Downloading chunks (62%)'],
    '1.4 s',
    'Course sync',
  ),
  event(
    'sync-fall-2026',
    'Synced Fall 2026',
    'Today',
    'Completed',
    null,
    '10:42 AM',
    ['Checked course manifest', 'Updated 24 file entries'],
    '318 ms',
    'Course sync',
  ),
  event(
    'retrieve-lab',
    'Retrieved Lab 3.ipynb',
    'Today',
    'Completed',
    'lab',
    '9:18 AM',
    ['Located in workspace index', 'Verified checksum'],
    '612 ms',
    'Course sync',
  ),
  event(
    'pdf',
    'Read Lecture 4.pdf',
    'Today',
    'Completed',
    'pdf',
    '9:04 AM',
    ['Found in cache', 'Decrypted in memory', 'Sent to Codex'],
    '842 ms',
    'Local cache',
  ),
  event(
    'retrieve-slides',
    'Retrieved Week 6.pptx',
    'Yesterday',
    'Completed',
    'slides',
    '4:55 PM',
    ['Located in workspace index', 'Cached locally'],
    '1.1 s',
    'Course sync',
  ),
  event(
    'retrieve-doc',
    'Retrieved Reading list.docx',
    'Yesterday',
    'Completed',
    'doc',
    '2:10 PM',
    ['Located in workspace index', 'Cached locally'],
    '294 ms',
    'Course sync',
  ),
  event(
    'failed-retrieval',
    'Failed retrieval of Midterm notes.pdf',
    'Earlier',
    'Failed',
    null,
    'Mon, 8:30 AM',
    ['Requested from course drive', 'Transfer timed out'],
    '10.0 s',
    'Course sync',
  ),
]);

const filesById = new Map(catalog.map((entry) => [entry.id, entry]));
const eventsById = new Map(events.map((entry) => [entry.id, entry]));

export function search(query = '', ext = '') {
  if (typeof query !== 'string' || typeof ext !== 'string') return [];
  const q = query.trim().toLowerCase();
  const e = ext.trim().toLowerCase();
  if (e.includes('.')) return [];
  return catalog.filter((entry) => {
    const matchesQuery =
      q === '' || entry.name.toLowerCase().includes(q) || entry.course.toLowerCase().includes(q);
    const matchesExt = e === '' || extensionOf(entry.name) === e;
    return matchesQuery && matchesExt;
  });
}

export function activity(f = 'All') {
  if (typeof f !== 'string') return [];
  if (f === 'All') return events.slice();
  return events.filter((entry) => entry.status === f);
}

export function target(evId) {
  if (typeof evId !== 'string') return null;
  const entry = eventsById.get(evId);
  if (!entry || typeof entry.fileId !== 'string') return null;
  return filesById.get(entry.fileId) ?? null;
}
