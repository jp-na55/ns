// 絵文字キーパッド: 絵文字を並べて「コード」を作る。キーの位置は表示のたびに並べ替える(のぞき見対策)。
// 使い方:
//   const pad = EmojiKeypad({ pool: [...], max: 8, slotsEl, keypadEl, deleteBtn, clearBtn, onChange(values) {} });
//   pad.value() で入力中のコード(文字列)、pad.clear() で消去、pad.reshuffle() で並べ替え
(function () {
    function shuffle(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
    }

    window.EmojiKeypad = function (o) {
        const values = [];

        function drawSlots() {
            o.slotsEl.innerHTML = "";
            for (let i = 0; i < o.max; i++) {
                const d = document.createElement("span");
                d.className = "emo-slot";
                if (i < values.length) {
                    d.textContent = values[i];
                } else {
                    d.classList.add("emo-empty");
                    d.textContent = "•";
                }
                o.slotsEl.appendChild(d);
            }
            if (typeof o.onChange === "function") o.onChange(values.slice());
        }

        function drawKeys() {
            o.keypadEl.innerHTML = "";
            shuffle(o.pool).forEach(function (emoji) {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "emo-key";
                b.textContent = emoji;
                b.setAttribute("aria-label", "絵文字 " + emoji);
                b.addEventListener("click", function () {
                    if (values.length < o.max) {
                        values.push(emoji);
                        drawSlots();
                    }
                });
                o.keypadEl.appendChild(b);
            });
        }

        if (o.deleteBtn) o.deleteBtn.addEventListener("click", function () { values.pop(); drawSlots(); });
        if (o.clearBtn) o.clearBtn.addEventListener("click", function () { values.length = 0; drawSlots(); });

        drawKeys();
        drawSlots();

        return {
            value: function () { return values.join(""); },
            length: function () { return values.length; },
            clear: function () { values.length = 0; drawSlots(); },
            reshuffle: function () { values.length = 0; drawKeys(); drawSlots(); },
        };
    };
})();
