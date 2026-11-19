import { Suspense } from "react";
import { QuickstartChat } from "@/components/quickstart/chat/QuickstartChat";

export default function QuickstartPage() {
  // QuickstartChat reads ?example= (useSearchParams needs a Suspense boundary)
  return <Suspense><QuickstartChat /></Suspense>;
}
