# Character cards

Stored normalised as V2/V3: `{ "spec": "chara_card_v3", "spec_version": "3.0", "data": { ... } }`.

data fields: name, description, personality, scenario, first_mes, mes_example, creator_notes, system_prompt, post_history_instructions, alternate_greetings [], tags [], creator, character_version, group_only_greetings [], character_book { name, entries [] }, extensions { regex_scripts [], depth_prompt { prompt, depth, role }, talkativeness, fav, world, ... }.

- mes_example: blocks starting with `<START>`, lines like `{{user}}: ...` / `{{char}}: ...`.
- first_mes and alternate_greetings become the swipes of a new chat's first message.
- The avatar is characters/<id>/avatar.png (base64 PNG); exporting writes the card into the PNG (chara + ccv3 chunks).
- Keep extensions you don't understand: other apps use them.
- character_book entries use the card-book shape (see lorebooks.md).
