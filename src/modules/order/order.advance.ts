import { Prisma } from "../../generated/prisma/client";
import { OrderStatus, PaymentStatus } from "../../generated/prisma/enums";

const Decimal = Prisma.Decimal;
type Decimal = Prisma.Decimal;
type HistoryNote = { note: string | null; status?: OrderStatus };

const STAFF_NOTE = "Order placed by staff";
const STAFF_NOTE_PATTERN = /^Order placed by staff(?: · Advance ৳(\d+(?:\.\d+)?) paid by [^·]+)?(?: · from (.+))?$/;

export const staffNoteWhere = { note: { startsWith: STAFF_NOTE } } satisfies Prisma.OrderStatusHistoryWhereInput;

export const buildStaffNote = (source: string | undefined, advance: { amount: Decimal; method: string } | null) =>
    [STAFF_NOTE, advance && `Advance ৳${advance.amount.toFixed(2)} paid by ${advance.method}`, source && `from ${source}`]
        .filter(Boolean)
        .join(" · ");

export const readStaffNote = (history: HistoryNote[]) => {
    const match = history.map((entry) => entry.note?.match(STAFF_NOTE_PATTERN)).find(Boolean);
    return { advance: match?.[1] ? new Decimal(match[1]) : null, source: match?.[2] ?? null };
};

export const amountDue = (order: { total: Decimal; paymentStatus: PaymentStatus; statusHistory: HistoryNote[] }) => {
    if (order.paymentStatus !== PaymentStatus.PAID) return order.total;

    const { advance } = readStaffNote(order.statusHistory);
    return advance ? Decimal.max(order.total.sub(advance), 0) : new Decimal(0);
};

export const amountPaid = (order: { total: Decimal; statusHistory: { note: string | null; status: OrderStatus }[] }) => {
    const { advance } = readStaffNote(order.statusHistory);
    const delivered = order.statusHistory.some((entry) => entry.status === OrderStatus.DELIVERED);
    return advance && !delivered ? Decimal.min(advance, order.total) : order.total;
};
