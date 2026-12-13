import { useState } from "react";
import { Link } from "react-router";
import { Inbox } from "lucide-react";
import { onDeepButton } from "../components/buttons";
import { Card } from "../components/ui/Card";
import { FaqItem } from "../components/ui/FaqItem";
import { PageHeader } from "../components/ui/PageHeader";
import { Segmented } from "../components/ui/Segmented";

type Topic = "all" | "assistant" | "privacy" | "documents";

const QUESTIONS: { topic: Exclude<Topic, "all">; q: string; a: string }[] = [
  {
    topic: "assistant",
    q: "Where do the assistant’s answers come from?",
    a: "Only from documents your HR team has uploaded and put in use. Each answer shows the document and section it used. If the documents don’t cover your question, the assistant says so.",
  },
  {
    topic: "assistant",
    q: "Can the assistant approve my leave or make a decision about me?",
    a: "No. It explains what your company’s policies say. Approvals and decisions about leave, pay, performance or discipline are always made by people.",
  },
  {
    topic: "assistant",
    q: "What if the answer looks wrong?",
    a: "Mark it “not helpful” and raise an HR request. Your HR team will check the policy and can update the documents.",
  },
  {
    topic: "privacy",
    q: "Who can see my questions?",
    a: "Your conversations are private to you. HR sees the requests you choose to raise, not your conversations.",
  },
  {
    topic: "privacy",
    q: "What shouldn’t I type into the assistant?",
    a: "Please don’t share ID numbers, bank details, passwords or medical information. For a personal or sensitive matter, raise an HR request instead.",
  },
  {
    topic: "documents",
    q: "Who can upload documents?",
    a: "Company admins and HR managers. Upload approved policies and guidance only — never ID documents, payslips, medical or disciplinary records.",
  },
  {
    topic: "documents",
    q: "Why is a document “Needs attention”?",
    a: "It couldn’t be read — for example it’s password-protected, scanned without text, or damaged. The Documents page shows the reason; upload a fixed copy with “Replace file”.",
  },
];

const TOPICS: { id: Topic; label: string }[] = [
  { id: "all", label: "All" },
  { id: "assistant", label: "The assistant" },
  { id: "privacy", label: "Privacy" },
  { id: "documents", label: "Documents" },
];

export function HelpPage() {
  const [topic, setTopic] = useState<Topic>("all");
  const shown = QUESTIONS.filter((x) => topic === "all" || x.topic === topic);
  return (
    <>
      <PageHeader
        id="h-help"
        title="Help"
        description="How the HR assistant works, and how to reach a person."
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
        <Card labelledBy="faq-heading" className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="faq-heading" className="text-[18px] font-medium tracking-[-0.02em]">
              Common questions
            </h2>
            <Segmented
              id="help-topic"
              label="Filter questions by topic"
              options={TOPICS}
              value={topic}
              onChange={setTopic}
            />
          </div>
          <ul className="mt-3">
            {shown.map((x) => (
              <FaqItem key={x.q} q={x.q} a={x.a} />
            ))}
          </ul>
        </Card>
        <section aria-labelledby="person-heading" className="fy-swirl flex flex-col rounded-[20px] p-6">
          <span className="grid size-11 place-items-center rounded-[14px] bg-white/12">
            <Inbox aria-hidden="true" className="size-5" />
          </span>
          <h2 id="person-heading" className="mt-5 text-[22px] font-semibold tracking-[-0.02em]">
            Need a person?
          </h2>
          <p className="mt-2 text-[14.5px] text-on-deep-muted">
            For anything the documents don’t cover, or anything personal or sensitive, raise an HR request.
          </p>
          <Link to="/requests" className={`${onDeepButton} mt-6 w-fit`}>
            HR requests
          </Link>
        </section>
      </div>
    </>
  );
}
