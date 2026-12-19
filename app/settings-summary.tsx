type SummaryProps = {
    rowKey: string;
    icon: string;
    image?: string;
    title: string;
    value: string;
    detail?: string;
    open: boolean;
    onToggle: () => void;
};

export function SettingsSummary({rowKey, icon, image, title, value, detail, open, onToggle}:SummaryProps) {
    return <button type="button" id={"summary-"+rowKey} className="settings-summary" aria-expanded={open}
        aria-controls={"fields-"+rowKey} onClick={onToggle}>
        <span className="summary-icon" aria-hidden="true">
            {image ? <img loading="lazy" decoding="async" src={image} width={38} height={38} alt=""/> : icon}
        </span>
        <span className="summary-title">{title}{detail && <small>{detail}</small>}</span>
        <span className="summary-value">{value}</span>
        <span className="summary-chevron" aria-hidden="true"/>
    </button>;
}

// When the preceding editor collapses its height disappears above the next row.
export function revealEditor(key:string, selectName = false) {
    window.requestAnimationFrame(() => {
        const button = document.getElementById("summary-"+key);
        if (!button || button.getAttribute("aria-expanded")!=="true") return;
        if (selectName) {
            const input = document.getElementById("fields-"+key)?.querySelector<HTMLInputElement>("input[data-editor-name]");
            input?.focus({preventScroll:true});
            input?.select();
        }
        const top = button.getBoundingClientRect().top;
        if (selectName || top < 130 || top > window.innerHeight * .55) button.scrollIntoView({block:"start"});
    });
}
