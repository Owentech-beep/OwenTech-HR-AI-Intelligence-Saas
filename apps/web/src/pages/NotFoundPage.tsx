import { Link } from "react-router";

export function NotFoundPage() {
  return (
    <div className="space-y-3 py-12 text-center">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="text-slate-600">The page you are looking for does not exist.</p>
      <Link to="/" className="inline-block font-medium text-brand-600 underline-offset-4 hover:underline">
        Back to home
      </Link>
    </div>
  );
}
