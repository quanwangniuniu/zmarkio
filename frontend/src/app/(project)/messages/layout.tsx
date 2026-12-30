'use client';

import { useEffect, type ReactNode } from "react";
import { useChatStore } from "@/lib/chatStore";

export default function MessagesLayout({
    children,
}: {
    children: ReactNode;
}) {
    const setSelectedProjectId = useChatStore(
        (state) => state.setSelectedProjectId
    );

    const setCurrentChat = useChatStore(
        (state) => state.setCurrentChat
    );

    const setMessagesNavView = useChatStore(
        (state) => state.setMessagesNavView
    );

    useEffect(() => {
        return () => {
            setSelectedProjectId(null);
            setCurrentChat(null);
            setMessagesNavView(null);
        };
    }, [setSelectedProjectId, setCurrentChat, setMessagesNavView]);

    return <>{children}</>;
}
