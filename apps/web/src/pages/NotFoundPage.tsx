import { Compass } from "lucide-react";
import { MagneticLink } from "../components/ui/MagneticButton";

export function NotFoundPage() {
  return (
    <div className="grid min-h-[60dvh] place-items-center rounded-[26px] bg-muted px-6 py-16 text-center">
      <div className="max-w-md">
        <span className="mx-auto grid size-14 place-items-center rounded-[18px] bg-card text-brand-text shadow-card">
          <Compass aria-hidden="true" className="size-6" />
        </span>
        <h1 className="mt-6 text-[32px] leading-[1.1] font-semibold tracking-[-0.035em]">Page not found</h1>
        <p className="mt-3 text-muted-foreground">The page you are looking for does not exist.</p>
        <div className="mt-7 flex justify-center">
          <MagneticLink to="/">Back to home</MagneticLink>
        </div>
      </div>
    </div>
  );
}
