import {
  AlignLeft,
  AtSign,
  Calendar,
  CheckSquare,
  ChevronDownSquare,
  CircleDot,
  Hash,
  PenLine,
  Paperclip,
  Signature,
  Stamp,
  Type,
  User,
  type LucideIcon,
} from "lucide-react";
import type { FieldKind } from "@/lib/fields";

export const FIELD_ICONS: Record<FieldKind, LucideIcon> = {
  signature: Signature,
  initials: PenLine,
  text: Type,
  textarea: AlignLeft,
  checkbox: CheckSquare,
  radio: CircleDot,
  select: ChevronDownSquare,
  date: Calendar,
  name: User,
  email: AtSign,
  number: Hash,
  attachment: Paperclip,
  stamp: Stamp,
};
