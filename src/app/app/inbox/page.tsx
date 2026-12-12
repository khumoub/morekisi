import { getSession } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { listConversations } from "./actions";
import { Inbox } from "./inbox";

export const metadata = { title: "Inbox · Morekisi" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { current } = await getSession();
  const { c } = await searchParams;
  const conversations = await listConversations();
  return (
    <>
      <PageHeader
        title="Inbox"
        description="Your customers' WhatsApp, Facebook Messenger and Instagram chats in one place. On WhatsApp, replying takes a chat over from the bot; hand it back when you're done."
      />
      <Inbox initial={conversations} initialId={c ?? null} currency={current.currency} timezone={current.timezone} />
    </>
  );
}
