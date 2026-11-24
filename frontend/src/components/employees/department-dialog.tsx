"use client";

import { useState, type FormEvent } from "react";
import type { ApiDepartment } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { describeRequestError } from "@/services/api";
import { createDepartment } from "@/services/departments";

/**
 * "New department" dialog on the Employees page (Day 2, C8; owner decision N1). Mount it only
 * while it is open. The browser checks the same limits as the server (name 1-150 characters,
 * description at most 500); the server remains the authority and rejects duplicate names.
 */

const NAME_MAX = 150;
const DESCRIPTION_MAX = 500;
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

export function DepartmentDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (department: ApiDepartment) => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<{ name?: string; description?: string }>({});
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const trimmedName = name.trim();
    const trimmedDescription = description.trim();
    const found: { name?: string; description?: string } = {};
    if (trimmedName === "" || trimmedName.length > NAME_MAX || CONTROL_CHARACTER.test(trimmedName)) {
      found.name = `Enter a department name of 1 to ${NAME_MAX} characters.`;
    }
    if (trimmedDescription.length > DESCRIPTION_MAX || CONTROL_CHARACTER.test(trimmedDescription)) {
      found.description = `The description can have at most ${DESCRIPTION_MAX} characters.`;
    }
    setErrors(found);
    setFormError("");
    if (Object.keys(found).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const department = await createDepartment({
        name: trimmedName,
        description: trimmedDescription === "" ? null : trimmedDescription,
      });
      onCreated(department);
    } catch (failure: unknown) {
      setFormError(describeRequestError(failure));
      setSubmitting(false);
    }
  }

  return (
    <Modal open title="New department" description="Departments help you group employees and assign them to teams." onClose={() => (submitting ? undefined : onClose())}>
      <form className="grid gap-4" onSubmit={submit} noValidate>
        <Input
          label="Department name"
          name="name"
          id="department-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={NAME_MAX}
          autoComplete="off"
          error={errors.name}
        />
        <Input
          label="Description (optional)"
          name="description"
          id="department-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={DESCRIPTION_MAX}
          autoComplete="off"
          error={errors.description}
        />
        {formError && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {formError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            Add department
          </Button>
        </div>
      </form>
    </Modal>
  );
}
