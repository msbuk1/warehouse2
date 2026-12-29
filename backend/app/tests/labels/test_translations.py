"""Translation files (feature 38, stage 3)."""

from __future__ import annotations

import uuid
from typing import Any
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from app.domains.labels.catalogue import built_in_labels, placeholders_in
from app.domains.labels.xliff import XliffError, read_xliff
from app.tests.labels.test_labels import add_language, put

NS = {"x": "urn:oasis:names:tc:xliff:document:1.2"}
LABELS = built_in_labels()
SAVE = next(key for key, label in LABELS.items() if label.english == "Save")
WITH_VALUES = next(key for key, label in LABELS.items() if len(label.placeholders) == 2)
PLAIN = next(key for key, label in LABELS.items() if not label.placeholders and key != SAVE)


def export(client: TestClient, scope: str = "missing", language: str = "fr") -> ElementTree.Element:
    response = client.get(f"/api/v1/labels/translations/{language}", params={"scope": scope})
    assert response.status_code == 200, response.text
    assert f"warehouse2-labels-{language}.xlf" in response.headers["content-disposition"]
    return ElementTree.fromstring(response.content)


def units(root: ElementTree.Element) -> dict[str, ElementTree.Element]:
    return {str(unit.get("id")): unit for unit in root.iterfind(".//x:trans-unit", NS)}


def file_with(*entries: tuple[str, str, str], language: str = "fr", version: str = "1.2") -> str:
    body = "".join(
        f'<trans-unit id="{key}"><source>{source}</source><target>{target}</target></trans-unit>'
        for key, source, target in entries
    )
    return (
        f'<xliff version="{version}" xmlns="{NS["x"]}"><file original="x" source-language="en-GB"'
        f' target-language="{language}" datatype="plaintext"><body>{body}</body></file></xliff>'
    )


def shown(client: TestClient, key: str = SAVE) -> str:
    texts = client.get("/api/v1/labels/text/fr").json()["texts"]
    return str(texts.get(key, LABELS[key].english))


def send(
    client: TestClient, content: str | bytes, *, check: bool = False, replace: bool = False
) -> Any:
    return client.post(
        f"/api/v1/labels/translations/fr{'/check' if check else ''}",
        params={"replace_existing": replace},
        content=content,
        headers={"Idempotency-Key": str(uuid.uuid4()), "Content-Type": "application/x-xliff+xml"},
    )


def test_export_holds_only_untranslated_and_out_of_date_labels(manager: TestClient) -> None:
    add_language(manager)
    put(manager, SAVE, "fr", "Enregistrer")
    put(manager, PLAIN, "fr", "Ancien")
    put(manager, PLAIN, "en", "New words")

    missing = units(export(manager))
    assert len(missing) == len(LABELS) - 1
    assert SAVE not in missing
    target = missing[PLAIN].find("x:target", NS)
    assert target is not None
    assert (target.text, target.get("state")) == ("Ancien", "needs-review-translation")
    assert missing[PLAIN].findtext("x:source", namespaces=NS) == "New words"

    everything = units(export(manager, "all"))
    assert everything.keys() == LABELS.keys()
    assert everything[SAVE].findtext("x:target", namespaces=NS) == "Enregistrer"


def test_UI_07_export_locks_placeholders_and_states_the_limit(manager: TestClient) -> None:
    add_language(manager)
    exported = units(export(manager))
    unit = exported[WITH_VALUES]
    tags = unit.findall("x:source/x:ph", NS)
    assert {tag.get("id") for tag in tags} == LABELS[WITH_VALUES].placeholders
    assert unit.get("maxwidth") == str(LABELS[WITH_VALUES].max_length)
    for exported_unit in exported.values():
        ids = [tag.get("id") for tag in exported_unit.findall("x:source/x:ph", NS)]
        assert len(ids) == len(set(ids))


def test_a_translated_file_round_trips_unchanged(manager: TestClient) -> None:
    """Every label goes out, comes back translated and then exports as it came."""

    add_language(manager)
    root = export(manager)
    for unit in units(root).values():
        source, target = unit.find("x:source", NS), unit.find("x:target", NS)
        assert source is not None and target is not None
        target.text = "É" + (source.text or "")
        target.extend(list(source))
    result = send(manager, ElementTree.tostring(root)).json()
    assert result["is_saved"] is True
    assert result["counts"]["added"] == len(LABELS)
    assert result["entries_total"] == len(LABELS)
    assert len(result["entries"]) == 500

    assert units(export(manager)) == {}
    returned = manager.get("/api/v1/labels/translations/fr", params={"scope": "all"}).content
    assert {unit.key: unit.target for unit in read_xliff(returned).units} == {
        key: ("É" + label.english).strip() for key, label in LABELS.items()
    }
    assert send(manager, returned).json()["counts"]["unchanged"] == len(LABELS)


def test_check_saves_nothing_and_import_is_audited(
    manager: TestClient, platform_engine: Engine
) -> None:
    add_language(manager)
    content = file_with((SAVE, "Save", "Enregistrer"))
    checked = send(manager, content, check=True).json()
    assert (checked["is_saved"], checked["counts"]["added"]) == (False, 1)
    assert shown(manager) == "Save"

    assert send(manager, content).json()["counts"]["added"] == 1
    assert shown(manager) == "Enregistrer"
    with platform_engine.connect() as connection:
        count = connection.scalar(
            text("SELECT count(*) FROM audit_event WHERE action = 'labels.text_imported'")
        )
    assert count == 1


def test_UI_07_failed_entries_are_skipped_with_a_reason(manager: TestClient) -> None:
    add_language(manager)
    english = LABELS[WITH_VALUES].english
    content = file_with(
        (SAVE, "Save", "Enregistrer"),
        (SAVE, "Save", "Garder"),
        (WITH_VALUES, english, "Sans valeur"),
        (PLAIN, "Older words", "Vieux"),
        ("gone.label", "Gone", "Parti"),
    )
    result = send(manager, content).json()
    reasons = {entry["outcome"]: entry["reason"] for entry in result["entries"]}
    assert reasons["duplicate"] == "The file holds this label twice."
    assert reasons["unknown"] == "This label is no longer used."
    assert reasons["outdated"] == "Translated from older English: Older words"
    assert reasons["invalid"].startswith("Keep {")
    assert shown(manager) == "Enregistrer"
    assert shown(manager, PLAIN) == LABELS[PLAIN].english

    long = send(manager, file_with((SAVE, "Save", "x" * 201))).json()
    assert long["entries"][0]["reason"] == "This label can have at most 200 characters."
    assert send(manager, file_with((SAVE, "Save", " "))).json()["counts"]["blank"] == 1


def test_own_text_is_replaced_only_when_asked(manager: TestClient) -> None:
    add_language(manager)
    put(manager, SAVE, "fr", "Sauver")
    content = file_with((SAVE, "Save", "Enregistrer"))
    assert send(manager, content).json()["counts"]["kept"] == 1
    assert shown(manager) == "Sauver"

    replaced = send(manager, content, replace=True).json()
    assert replaced["counts"]["replaced"] == 1
    assert replaced["entries"][0]["current_text"] == "Sauver"
    assert shown(manager) == "Enregistrer"

    # Text whose English has changed was sent out for translation, so it is updated.
    put(manager, SAVE, "en", "Keep")
    updated = send(manager, file_with((SAVE, "Keep", "Garder"))).json()
    assert updated["counts"]["updated"] == 1
    assert shown(manager) == "Garder"


@pytest.mark.parametrize(
    ("content", "message"),
    [
        ("", "The file is empty."),
        ("not xml", "This is not a readable XLIFF file."),
        ("<html/>", "This is not an XLIFF file."),
        (file_with(version="2.0"), "Save the file as XLIFF 1.2."),
        (file_with(language="de"), "This file is for language de, not fr."),
        (file_with(language=""), "The file must name one target language."),
        ('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>', "DOCTYPE"),
    ],
)
def test_unusable_files_are_refused(manager: TestClient, content: str, message: str) -> None:
    add_language(manager)
    response = send(manager, content, check=True)
    assert response.status_code == 422
    assert message in response.text


def test_english_cannot_be_exported_and_a_country_is_accepted(manager: TestClient) -> None:
    add_language(manager)
    assert manager.get("/api/v1/labels/translations/en").status_code == 422
    assert manager.get("/api/v1/labels/translations/xx").status_code == 404
    content = file_with((SAVE, "Save", "Enregistrer"), language="fr-FR")
    assert send(manager, content).json()["counts"]["added"] == 1


def test_reader_copes_with_changes_translation_tools_make() -> None:
    content = (
        f'<xliff version="1.2" xmlns="{NS["x"]}"><file target-language="fr"><body><group>'
        '<trans-unit id="a"><source>Up to <ph id="n">{n}</ph></source>'
        '<seg-source><mrk mtype="seg" mid="1">Up to <ph id="n">{n}</ph></mrk></seg-source>'
        '<target><mrk mtype="seg" mid="1">Max <ph id="n"/> ou <x id="n-2"/></mrk></target>'
        "<alt-trans><target>Autre</target></alt-trans></trans-unit>"
        '<trans-unit id="b"><source>Save</source>'
        '<target state="needs-translation">Save</target></trans-unit>'
        '<trans-unit id="c"><source>SKU</source><target state="translated">SKU</target>'
        "</trans-unit></group></body></file></xliff>"
    )
    found = {unit.key: unit.target for unit in read_xliff(content.encode("utf-16")).units}
    assert found == {"a": "Max {n} ou {n}", "b": "", "c": "SKU"}
    assert placeholders_in(found["a"]) == {"n"}
    with pytest.raises(XliffError):
        read_xliff(b"<xliff")


def test_blank_entries_are_explained_when_nothing_can_be_saved(manager: TestClient) -> None:
    add_language(manager)
    plain = LABELS[PLAIN].english
    only_blank = send(manager, file_with((PLAIN, plain, "")), check=True).json()
    assert [entry["reason"] for entry in only_blank["entries"]] == [
        "No translation in the target line."
    ]

    # The translation was typed over the English instead of into the target.
    typed_over = send(manager, file_with((SAVE, "Enregistrer", "")), check=True).json()
    assert typed_over["counts"]["blank"] == 1
    assert "may have been typed over" in typed_over["entries"][0]["reason"]

    mixed = send(
        manager,
        file_with((WITH_VALUES, "Changed", ""), (PLAIN, plain, ""), (SAVE, "Save", "Enregistrer")),
        check=True,
    ).json()
    assert [entry["key"] for entry in mixed["entries"]] == [SAVE, WITH_VALUES]
