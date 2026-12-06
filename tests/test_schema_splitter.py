import unittest

from src.pipeline import split_sql_statements


class SqlStatementSplitterTests(unittest.TestCase):
    def test_dollar_quoted_function_body_stays_one_statement(self):
        script = """
        CREATE TABLE demo (id integer);
        CREATE FUNCTION demo_fn() RETURNS void AS $$
        BEGIN
            RAISE NOTICE 'inside; function';
            PERFORM 1;
        END;
        $$ LANGUAGE plpgsql;
        INSERT INTO demo VALUES (1);
        """
        statements = split_sql_statements(script)
        self.assertEqual(len(statements), 3)
        self.assertIn("RAISE NOTICE 'inside; function';", statements[1])
        self.assertIn("PERFORM 1;", statements[1])

    def test_semicolons_inside_strings_and_comments_are_ignored(self):
        script = """
        INSERT INTO demo VALUES ('a;b');
        -- comment; should not split
        SELECT "semi;colon" FROM demo;
        """
        statements = split_sql_statements(script)
        self.assertEqual(len(statements), 2)
        self.assertIn("'a;b'", statements[0])
        self.assertIn('"semi;colon"', statements[1])


if __name__ == "__main__":
    unittest.main()
