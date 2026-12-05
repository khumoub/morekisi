import { PageHeader } from "@/components/ui";
import { listConversations } from "./actions";
import { Inbox } from "./inbox";

export const metadata = { title: "Inbox · Morekisi" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const conversations = await listConversations();
  return (
    <>
      <PageHeader
        title="Inbox"
        description="Your customers' WhatsApp chats. Reply here to take a chat over from the bot; hand it back when you're done."
      />
      <Inbox initial={conversations} initialId={c ?? null} />
    </>
  );
}
