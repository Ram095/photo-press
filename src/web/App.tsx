import { Link, Route, Routes, useMatch, useParams } from 'react-router-dom';
import Home from './routes/Home';
import Create from './routes/Create';
import DevSample from './routes/DevSample';
import Editor from './routes/Editor';
import Print from './routes/Print';

function Placeholder({ title }: { title: string }) {
  const params = useParams();
  return (
    <main className="mx-auto max-w-3xl px-6 py-24 text-center">
      <h1 className="text-3xl">{title}</h1>
      <p className="mt-3 text-muted-foreground">Coming soon{params.id ? ` (book ${params.id.slice(0, 8)})` : ''}.</p>
      <Link to="/" className="mt-6 inline-block text-primary underline underline-offset-4">Back to your books</Link>
    </main>
  );
}

export default function App() {
  // The editor is a full-window workspace with its own top bar; the print route has no chrome at all.
  const inEditor = useMatch('/book/:id/*') !== null;
  const inPrint = useMatch('/print/*') !== null;
  return (
    <>
      {!inEditor && !inPrint && <header className="mx-auto flex max-w-5xl items-baseline justify-between px-6 pt-8">
        <Link to="/" className="font-display text-2xl font-semibold tracking-tight">
          Keepsake<span className="text-primary">.</span>
        </Link>
        <span className="text-xs uppercase tracking-[0.22em] text-muted-foreground">photobooks, made slowly</span>
      </header>}
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/new" element={<Create />} />
        {/* One route for pages and cover, so switching keeps the editor's book state and undo history. */}
        <Route path="/book/:id/*" element={<Editor />} />
        <Route path="/print/:id/:kind" element={<Print />} />
        {import.meta.env.DEV && <Route path="/dev/sample" element={<DevSample />} />}
        <Route path="*" element={<Placeholder title="Not found" />} />
      </Routes>
    </>
  );
}
