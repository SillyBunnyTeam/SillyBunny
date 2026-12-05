/* PROTOTYPE, THROWAWAY. Never merges. Plan: ~/.opencode/plan/PENDING/gnome-deviation-prototype/plan.md
   Switch for two variants of DESIGN.md deviations, on the real application:

     ?sb-proto=body-1.4,art-rows-boxed   either, both or none ("none" or an empty value turns both off)

   The variants are CSS in css/prototype-gnome-deviation.css, scoped by `data-sb-proto` on <html>. The choice is kept in
   the URL and in sessionStorage, because the application can rewrite the URL. The URL wins when it has the parameter.
   Alt+Shift+1 and Alt+Shift+2 toggle the variants, because a modal dialog makes the bar inert. */
(() => {
    const VARIANTS = ['body-1.4', 'art-rows-boxed'];
    const PARAMETER = 'sb-proto';
    const VARIANT_KEY = 'sbProtoVariants';
    const COLLAPSED_KEY = 'sbProtoCollapsed';

    const parse = text => (text ?? '').split(',').map(name => name.trim()).filter(name => VARIANTS.includes(name));

    function readInitial() {
        const url = new URL(location.href);
        if (url.searchParams.has(PARAMETER)) {
            return parse(url.searchParams.get(PARAMETER));
        }
        try {
            return parse(sessionStorage.getItem(VARIANT_KEY));
        } catch {
            return [];
        }
    }

    let active = readInitial();

    function apply() {
        document.documentElement.setAttribute('data-sb-proto', active.join(' '));
        try {
            sessionStorage.setItem(VARIANT_KEY, active.join(','));
        } catch { /* storage is blocked: the URL parameter alone keeps the choice */ }
        const url = new URL(location.href);
        url.searchParams.set(PARAMETER, active.length ? active.join(',') : 'none');
        history.replaceState(history.state, '', url);
        document.querySelectorAll('#sbProtoBar input').forEach((box) => {
            box.checked = active.includes(box.dataset.variant);
        });
        const count = document.querySelector('#sbProtoBar .sbProtoCount');
        if (count) {
            count.textContent = `${active.length}/${VARIANTS.length}`;
        }
    }

    function toggle(name) {
        active = active.includes(name) ? active.filter(item => item !== name) : [...active, name];
        apply();
    }

    function buildBar() {
        const bar = document.createElement('div');
        bar.id = 'sbProtoBar';
        const head = document.createElement('div');
        head.className = 'sbProtoHead';
        head.title = 'Prototype switch (click to collapse). Alt+Shift+1 and Alt+Shift+2 toggle the variants.';
        head.innerHTML = '<span>PROTOTYPE <span class="sbProtoCount"></span></span><span>▾</span>';
        let collapsed = false;
        try {
            collapsed = sessionStorage.getItem(COLLAPSED_KEY) === 'true';
        } catch { /* default: expanded */ }
        bar.dataset.collapsed = String(collapsed);
        head.addEventListener('click', () => {
            if (head.dataset.justDragged) {
                delete head.dataset.justDragged;
                return;
            }
            const next = bar.dataset.collapsed !== 'true';
            bar.dataset.collapsed = String(next);
            try {
                sessionStorage.setItem(COLLAPSED_KEY, String(next));
            } catch { /* not kept */ }
        });
        // Dragging the head moves the bar off whatever it covers; a drag is not a click.
        let drag = null;
        head.addEventListener('pointerdown', (event) => {
            const box = bar.getBoundingClientRect();
            drag = { dx: event.clientX - box.left, dy: event.clientY - box.top, moved: false, x: event.clientX, y: event.clientY };
            head.setPointerCapture(event.pointerId);
        });
        head.addEventListener('pointermove', (event) => {
            if (!drag) return;
            if (Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y) > 6) drag.moved = true;
            if (!drag.moved) return;
            bar.style.insetInlineStart = 'auto';
            bar.style.transform = 'none';
            bar.style.left = `${Math.max(0, Math.min(innerWidth - 40, event.clientX - drag.dx))}px`;
            bar.style.top = `${Math.max(0, Math.min(innerHeight - 24, event.clientY - drag.dy))}px`;
        });
        head.addEventListener('pointerup', () => {
            const moved = drag?.moved;
            drag = null;
            if (moved) head.dataset.justDragged = 'true';
        });
        bar.append(head);
        VARIANTS.forEach((name, index) => {
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.dataset.variant = name;
            box.addEventListener('change', () => toggle(name));
            label.append(box, `${index + 1}: ${name}`);
            bar.append(label);
        });
        document.documentElement.append(bar);
        apply();
    }

    window.addEventListener('keydown', (event) => {
        if (event.altKey && event.shiftKey && (event.code === 'Digit1' || event.code === 'Digit2')) {
            toggle(VARIANTS[event.code === 'Digit1' ? 0 : 1]);
        }
    });

    document.documentElement.setAttribute('data-sb-proto', active.join(' '));
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', buildBar, { once: true });
    } else {
        buildBar();
    }
})();
