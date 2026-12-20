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

    useEffect(() => {
        return () => {
            setSelectedProjectId(null);
            setCurrentChat(null);
        };
    }, [setSelectedProjectId, setCurrentChat]);

    return <>{children}</>;
}