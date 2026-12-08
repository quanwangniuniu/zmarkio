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

    useEffect(() => {
        return () => {
            setSelectedProjectId(null);
        };
    }, [setSelectedProjectId]);

    return <>{children}</>
}