import { FileCode, FileText, Presentation, FileType, Table } from 'lucide-react';
import type { FileItem as Item } from './Browsing';
const icons = { lab: FileCode, pdf: FileType, slides: Presentation, doc: FileText };
export function Mark({ item }: { item: Item }) {
  if (item.name.endsWith('.pdf'))
    return (
      <svg
        className="pdf"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 2h11l5 5v15H4zM15 2v5h5" />
        <path strokeWidth="1.1" d="M8 16c4-2 5-10 3-9s3 10 6 7-13 0-10 3q0 1 1-1Z" />
      </svg>
    );
  const ext = item.name.split('.').pop();
  const kind =
    ext === 'pptx'
      ? 'slides'
      : ext === 'ipynb'
        ? 'lab'
        : ext === 'csv' || ext === 'xlsx'
          ? 'csv'
          : 'doc';
  const Icon = kind === 'csv' ? Table : icons[kind];
  return <Icon className={kind} />;
}
