export const localPhone = (phone: string) => phone.replace(/^\+?88(?=01)/, "");

export const phoneVariants = (phone: string) => {
    const local = localPhone(phone);
    return [local, `+88${local}`];
};
