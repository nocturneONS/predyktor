from src.prediction_v2.normalize import canonical_pair, norm_name, resolve

def test_pair():
    assert canonical_pair("99","12","99")==("12","99",0)
    assert canonical_pair("12","99","12")==("12","99",1)
    assert canonical_pair("12","12","12") is None

def test_names_and_identity():
    assert norm_name(" João Sousa ")=="joao sousa"
    idx={"alex smith":{"1","2"},"john doe":{"3"}}
    assert resolve("Alex Smith",idx,{})==(None,"ambiguous_legacy_name")
    assert resolve("John Doe",idx,{})==("3","exact_legacy_name")


def test_full_token_order_variant_resolves_but_initials_do_not():
    idx = {"karan singh": {"123"}}
    assert resolve("Singh Karan", idx, {}) == ("123", "exact_full_token_set")
    assert resolve("K. Singh", idx, {}) == (None, "unmapped_name")
