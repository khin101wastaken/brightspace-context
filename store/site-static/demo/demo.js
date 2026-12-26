const courses = document.getElementById('courses');
const feedback = document.getElementById('feedback');
const access = document.getElementById('access');
let signedIn = true;
let readingAdded = false;

function renderModule(module) {
  const row = document.createElement('details');
  row.id = 'module-' + module.ModuleId;
  row.open = true;
  const title = document.createElement('summary');
  title.textContent = module.Title;
  row.append(title);

  const notes = document.createElement('div');
  notes.className = 'notes';
  const description = new DOMParser().parseFromString(module.Description.Html, 'text/html');
  for (const paragraph of description.body.querySelectorAll('p')) {
    const text = document.createElement('p');
    text.textContent = paragraph.textContent;
    notes.append(text);
  }
  row.append(notes, ...module.Modules.map(renderModule));

  const files = document.createElement('ul');
  files.className = 'files';
  for (const topic of module.Topics) {
    const item = document.createElement('li');
    item.id = 'document-' + topic.TopicId;
    const kind = document.createElement('small');
    const file = topic.TypeIdentifier === 'File';
    kind.textContent = file ? topic.Url.split('.').at(-1).toUpperCase() : 'LINK';
    item.append(kind);
    if (topic.IsLocked) {
      item.append(`${topic.Title} · Locked sample`);
      item.className = 'locked';
    } else {
      const link = document.createElement('a');
      link.textContent = topic.Title;
      link.href = topic.Url;
      if (file) link.download = '';
      else {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      item.append(link);
    }
    files.append(item);
  }
  row.append(files);
  return row;
}

function renderLibrary(library) {
  if (!signedIn) {
    access.textContent = 'Demo access expired';
    const message = document.createElement('p');
    message.textContent = 'Restore demo access to browse the fictional courses.';
    courses.replaceChildren(message);
    return;
  }
  const visible = readingAdded ? library.updated : library.initial;
  access.textContent = `${visible.length} courses`;
  courses.replaceChildren(...visible.map(course => {
    const section = document.createElement('article');
    section.className = 'course';
    const title = document.createElement('h3');
    title.textContent = course.name;
    section.append(title, ...course.modules.map(renderModule));
    return section;
  }));
}

const controls = {
  'add-reading'() { readingAdded = true; return 'Sample reading added to Week 1: Observation.'; },
  'sign-out'() { signedIn = false; return 'Demo access expired.'; },
  'sign-in'() { signedIn = true; return 'Demo access restored.'; },
  reset() { signedIn = true; readingAdded = false; return 'Sample content reset.'; },
};

const buttons = document.querySelectorAll('[data-action]');
try {
  for (const button of buttons) button.disabled = true;
  const response = await fetch('/demo/library.json');
  if (!response.ok) throw new Error('Sample courses unavailable. Reload the page to try again.');
  const library = await response.json();
  renderLibrary(library);
  document.getElementById(location.hash.slice(1))?.scrollIntoView();
  for (const button of buttons) {
    button.disabled = false;
    button.addEventListener('click', () => {
      feedback.textContent = controls[button.dataset.action]();
      renderLibrary(library);
    });
  }
} catch {
  access.textContent = 'Sample courses unavailable';
  feedback.textContent = 'Reload the page to try again.';
}
