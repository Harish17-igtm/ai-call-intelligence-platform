"use client";

import { notFound, useParams } from "next/navigation";
import { Card, PageTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { useSession } from "@/services/auth";

const SECTIONS = {
  team: {
    title: "My Team",
    description: "Employee directory for your directly assigned team.",
  },
  performance: {
    title: "Team Performance",
    description: "Performance information for your directly assigned team.",
  },
  feedback: {
    title: "Feedback",
    description: "Manager feedback for your directly assigned team.",
  },
  "training-requirements": {
    title: "Training Requirements",
    description: "Training requirements for your directly assigned team.",
  },
  tasks: {
    title: "Team Tasks",
    description: "Tasks assigned to your directly assigned team.",
  },
  reports: {
    title: "Team Reports",
    description: "Reports based on data available to your directly assigned team.",
  },
  profile: {
    title: "My Profile",
    description: "Your Manager profile.",
  },
} as const;

type ManagerSection = keyof typeof SECTIONS;

function isManagerSection(section: string): section is ManagerSection {
  return Object.hasOwn(SECTIONS, section);
}

export default function ManagerSectionPage() {
  const { section } = useParams<{ section: string }>();
  if (!isManagerSection(section)) {
    notFound();
  }

  const roleCode = useSession()?.user.roleCode;
  const page = SECTIONS[section];

  return (
    <>
      <PageTitle title={page.title} description={page.description} />
      <Card>
        <EmptyState
          title={roleCode === "MANAGER" ? "Section not implemented yet" : "Not available for your role"}
          description={
            roleCode === "MANAGER"
              ? "This navigation destination is a placeholder. It does not load or change team data."
              : "This section is available only in the Manager workspace."
          }
        />
      </Card>
    </>
  );
}
